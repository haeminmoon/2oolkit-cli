# Kiwoom Securities (키움증권) — coverage

**Source of truth**: the official REST API guide <https://openapi.kiwoom.com/guide/apiguide>, through its own
"JSON 다운로드" export (`POST https://openapi.kiwoom.com/guide/getApiInfoListAjax`, 375 APIs on 2026-12-05: every TR's
URL, transport, 호출 한도 (call limit), request/response fields) and the error table (`POST /errorcode/getErrorCodeListAjax`).
Method names come from Kiwoom's SDK repo <https://github.com/Kiwoom-Securities/Kiwoom-REST-API> (commit 9234fda,
2026-12-03: one example file per TR). That repo's `kiwoom_api_spec.json` lags the guide: it lacks 40 published TRs
and still lists 2 the guide dropped.

`scripts/gen-endpoints.ts` turns both into `endpoints.data.ts` (api-id → path, category, read/write, call limit,
request fields with labels / allowed values / nesting, response list keys, realtime FIDs) and `api.generated.ts`
(typed request map + one client method per TR). Regenerate:

```
curl -sX POST https://openapi.kiwoom.com/guide/getApiInfoListAjax -o /tmp/kiwoom-guide.json
git clone --depth 1 https://github.com/Kiwoom-Securities/Kiwoom-REST-API /tmp/kiwoom-rest-api
npx tsx src/exchanges/kiwoom/scripts/gen-endpoints.ts /tmp/kiwoom-guide.json /tmp/kiwoom-rest-api
```

`LIVE=1 npx vitest run src/exchanges/kiwoom/__tests__/endpoints.test.ts` re-downloads the guide export and fails on
any drift (missing TR, path, transport, field name, required flag, list key, call limit).

## Summary

| | count | how it is reached |
|---|---|---|
| APIs in the guide export | 375 | |
| OAuth (au10001 issue, au10002 revoke) | 2 | `issueToken()` / `revokeToken()`, `auth token` / `auth revoke` |
| 국내주식 TRs (incl. 4 condition-search TRs over WebSocket) | 219 | generated method + `api <id>`; named commands below |
| 미국주식 TRs (incl. 4 condition-search TRs over WebSocket) | 131 | generated method + `api <id>`; `us …` named commands |
| Realtime types (domestic 19 + US 4) + condition pushes `02` / `S2` | 25 | `KiwoomRealtime.register/unregister`, `stream subscribe -t <type>` + shortcuts, `condition watch` |
| TRs only in the repo spec, gone from the guide (ka10087, ka10098) | 2 | kept, flagged `deprecated`; commands warn |
| Named CLI commands | 163 (27 write) | 174 TRs have a named command; the other 180 are reached with `api <id>` |

Every TR is reachable three ways: `client.<method>(nativeParams)` (typed), `client.tr('<api-id>', params)` /
`client.call(...)`, and `2oolkit kiwoom api <api-id|method> --params '<json>'` (offline required/unknown-field check
against the guide; write TRs go through `confirmWrite`). `raw POST <path> --api-id <id>` reaches anything else.

**`api` vs `raw`**: `api` is read/write aware — a read TR runs directly, a write TR (`write: true` in the table)
prints the dry-run preview unless `--yes`. `raw` sends every TR as a POST, and per the CLI rules a non-GET is always
gated, so even a read TR through `raw` needs `--yes` (tests: `cli.test.ts` "raw is always a dry run …", "api is
read/write aware …"). Use `api` for documented TRs.

## Endpoint table

Verified: **guide** = path, transport, request field names + required flags, response list keys and call limit equal
the guide export (`endpoints.test.ts`, LIVE drift test; offline integrity tests on the generated table) ·
**cli** = the named command's request body (or dry-run preview) was checked against the guide fields — every
required field present, no undocumented field, enumerated values within the documented codes (`commands.test.ts`) ·
**unit** = exact body asserted against the guide's own request example or documented field order
(`builders.test.ts`) · **http** / **ws** = sent through the stubbed transport with exact URL/header/body assertions
(`client.test.ts`, `cli.test.ts`, `realtime.test.ts`). Flags: W = state-changing (`writeCommand` + `confirmWrite`,
`api` gates it), WS = WebSocket TR, gone = not in the current guide (**spec-file** = fields from the repo spec file).
Nothing was sent to Kiwoom with credentials (no public endpoints exist; see `## Verification`).

| api-id | TR | path | client method | CLI | verified |
|---|---|---|---|---|---|
| **OAuth 인증 > 접근토큰발급** (1) | | | | | |
| au10001 | 접근토큰 발급 | /oauth2/token | issueToken() / getAccessToken() | `auth token` | guide+http |
| **OAuth 인증 > 접근토큰폐기** (1) | | | | | |
| au10002 | 접근토큰폐기 (W) | /oauth2/revoke | revokeToken() | `auth revoke` | guide+http |
| **국내주식 > 계좌** (33) | | | | | |
| ka00001 | 계좌번호조회 | /api/dostk/acnt | listDomesticAccounts() | `account list` | guide+cli |
| ka01690 | 일별잔고수익률 | /api/dostk/acnt | getDomesticDailyBalanceReturnRate() | `api ka01690` | guide |
| ka10072 | 일자별종목별실현손익요청_일자 | /api/dostk/acnt | getDomesticRealizedPnlByDateAndStock() | `api ka10072` | guide |
| ka10073 | 일자별종목별실현손익요청_기간 | /api/dostk/acnt | getDomesticRealizedPnlByPeriodAndStock() | `account pnl-by-stock` | guide+cli |
| ka10074 | 일자별실현손익요청 | /api/dostk/acnt | getDomesticDailyRealizedPnl() | `account pnl` | guide+cli |
| ka10075 | 미체결요청 | /api/dostk/acnt | getDomesticUnfilledOrders() | `account orders` | guide+cli+http |
| ka10076 | 체결요청 | /api/dostk/acnt | getDomesticFilledOrders() | `account fills` | guide+cli |
| ka10077 | 당일실현손익상세요청 | /api/dostk/acnt | getDomesticTodayRealizedPnlDetail() | `account pnl-today` | guide+cli |
| ka10085 | 계좌수익률요청 | /api/dostk/acnt | getDomesticAccountReturnRate() | `account returns` | guide+cli |
| ka10088 | 미체결 분할주문 상세 | /api/dostk/acnt | getDomesticUnfilledSplitOrderDetail() | `account split-order` | guide+cli |
| ka10170 | 당일매매일지요청 | /api/dostk/acnt | getDomesticTodayTradeJournal() | `account journal` | guide+cli |
| kt00001 | 예수금상세현황요청 | /api/dostk/acnt | getDomesticDepositDetail() | `account deposit` | guide+cli |
| kt00002 | 일별추정예탁자산현황요청 | /api/dostk/acnt | getDomesticDailyEstimatedDepositAsset() | `account daily-assets` | guide+cli |
| kt00003 | 추정자산조회요청 | /api/dostk/acnt | getDomesticEstimatedAsset() | `account assets` | guide+cli |
| kt00004 | 계좌평가현황요청 | /api/dostk/acnt | getDomesticAccountEvaluationStatus() | `account evaluation` | guide+cli |
| kt00005 | 체결잔고요청 | /api/dostk/acnt | getDomesticOrderFillBalance() | `account settled` | guide+cli |
| kt00007 | 계좌별주문체결내역상세요청 | /api/dostk/acnt | getDomesticAccountOrderFillDetail() | `account history` | guide+cli |
| kt00008 | 계좌별익일결제예정내역요청 | /api/dostk/acnt | getDomesticAccountNextDaySettlement() | `account settlement` | guide+cli |
| kt00009 | 계좌별주문체결현황요청 | /api/dostk/acnt | getDomesticAccountOrderFillStatus() | `account order-status` | guide+cli |
| kt00010 | 주문인출가능금액요청 | /api/dostk/acnt | getDomesticOrderWithdrawableAmount() | `account withdrawable` | guide+cli |
| kt00011 | 증거금율별주문가능수량조회요청 | /api/dostk/acnt | getDomesticOrderableQuantityByMarginRate() | `account orderable` | guide+cli |
| kt00012 | 신용보증금율별주문가능수량조회요청 | /api/dostk/acnt | getDomesticOrderableQuantityByCreditMarginRate() | `account orderable-credit` | guide+cli |
| kt00013 | 증거금세부내역조회요청 | /api/dostk/acnt | getDomesticMarginDetail() | `account margin` | guide+cli |
| kt00015 | 위탁종합거래내역요청 | /api/dostk/acnt | getDomesticBrokerageAccountTransactionHistory() | `account transactions` | guide+cli |
| kt00016 | 일별계좌수익률상세현황요청 | /api/dostk/acnt | getDomesticDailyAccountReturnRateDetail() | `account daily-returns` | guide+cli |
| kt00017 | 계좌별당일현황요청 | /api/dostk/acnt | getDomesticAccountTodayStatus() | `account today` | guide+cli |
| kt00018 | 계좌평가잔고내역요청 | /api/dostk/acnt | getDomesticAccountEvaluationBalance() | `account balance` | guide+cli |
| kt50020 | 금현물 잔고확인 | /api/dostk/acnt | getDomesticGoldSpotBalance() | `gold balance` | guide+cli |
| kt50021 | 금현물 예수금 | /api/dostk/acnt | getDomesticGoldSpotDeposit() | `gold deposit` | guide+cli |
| kt50030 | 금현물 주문체결전체조회 | /api/dostk/acnt | getDomesticAllGoldSpotOrderFills() | `api kt50030` | guide |
| kt50031 | 금현물 주문체결조회 | /api/dostk/acnt | getDomesticGoldSpotOrderFills() | `gold fills` | guide+cli |
| kt50032 | 금현물 거래내역조회 | /api/dostk/acnt | getDomesticGoldSpotTransactionHistory() | `api kt50032` | guide |
| kt50075 | 금현물 미체결조회 | /api/dostk/acnt | getDomesticGoldSpotUnfilledOrders() | `gold orders` | guide+cli |
| **국내주식 > 공매도** (1) | | | | | |
| ka10014 | 공매도추이요청 | /api/dostk/shsa | getDomesticShortSaleTrend() | `market short-sale` | guide+cli |
| **국내주식 > 관심종목** (2) | | | | | |
| ka01300 | 관심종목 그룹 리스트 조회 | /api/dostk/watchlist | getDomesticWatchlistGroups() | `account watchlists` | guide+cli |
| ka01301 | 관심종목 그룹 상세 조회 | /api/dostk/watchlist | getDomesticWatchlistGroupDetail() | `account watchlist` | guide+cli |
| **국내주식 > 기관/외국인** (3) | | | | | |
| ka10008 | 주식외국인종목별매매동향 | /api/dostk/frgnistt | getDomesticStockForeignInvestorTradeTrend() | `market foreign` | guide+cli |
| ka10131 | 기관외국인연속매매현황요청 | /api/dostk/frgnistt | getDomesticInstitutionForeignInvestorTradeStreak() | `api ka10131` | guide |
| ka52301 | 금현물투자자현황 | /api/dostk/frgnistt | getDomesticGoldSpotInvestorStatus() | `api ka52301` | guide |
| **국내주식 > 대차거래** (4) | | | | | |
| ka10068 | 대차거래추이요청 | /api/dostk/slb | getDomesticStockLendingTradeTrend() | `api ka10068` | guide |
| ka10069 | 대차거래상위10종목요청 | /api/dostk/slb | getDomesticStockLendingTop10Stocks() | `api ka10069` | guide |
| ka20068 | 대차거래추이요청(종목별) | /api/dostk/slb | getDomesticStockLendingTradeTrendByStock() | `market lending` | guide+cli |
| ka90012 | 대차거래내역요청 | /api/dostk/slb | getDomesticStockLendingTradeHistory() | `api ka90012` | guide |
| **국내주식 > 소수점** (10) | | | | | |
| ka14640 | 소수점 가능종목 전체조회 | /api/dostk/frac | listDomesticFractionalStocks() | `frac stocks` | guide+cli |
| kt14401 | 소수점 매수주문 (W) | /api/dostk/frac | buyDomesticFractionalStock() | `frac buy` | guide+cli+unit+http |
| kt14402 | 소수점 매도주문 (W) | /api/dostk/frac | sellDomesticFractionalStock() | `frac sell` | guide+cli+unit+http |
| kt14403 | 소수점 취소주문 (W) | /api/dostk/frac | cancelDomesticFractionalOrder() | `frac cancel` | guide+cli+unit+http |
| kt14404 | 소수점 체결배분내역 조회 | /api/dostk/frac | getDomesticFractionalFills() | `frac fills` | guide+cli |
| kt14405 | 소수점 미체결내역 조회 | /api/dostk/frac | getDomesticFractionalUnfilledOrders() | `frac orders` | guide+cli |
| kt14406 | 소수점 주문가능금액 조회 | /api/dostk/frac | getDomesticFractionalOrderableAmount() | `frac orderable` | guide+cli |
| kt14407 | 소수점 잔고조회 | /api/dostk/frac | getDomesticFractionalBalance() | `frac balance` | guide+cli |
| kt14430 | 소수점 온주전환 내역 조회 | /api/dostk/frac | getDomesticFractionalConversionHistory() | `frac conversions` | guide+cli |
| kt14641 | 소수점 가능여부 조회 | /api/dostk/frac | checkDomesticFractionalEligibility() | `frac check` | guide+cli |
| **국내주식 > 순위정보** (28) | | | | | |
| ka00190 | 대량체결상위 | /api/dostk/rkinfo | getDomesticBlockTradeTop() | `rank block-trades` | guide+cli |
| ka00196 | 체결금액대별매매비중 | /api/dostk/rkinfo | getDomesticTradeValueBandRatio() | `api ka00196` | guide |
| ka04196 | 수익률상위고객매매상세 | /api/dostk/rkinfo | getDomesticTopReturnCustomerTradeDetail() | `api ka04196` | guide |
| ka10020 | 호가잔량상위요청 | /api/dostk/rkinfo | getDomesticOrderBookDepthTop() | `rank orderbook` | guide+cli |
| ka10021 | 호가잔량급증요청 | /api/dostk/rkinfo | getDomesticOrderBookDepthSurge() | `api ka10021` | guide |
| ka10022 | 잔량율급증요청 | /api/dostk/rkinfo | getDomesticOrderBalanceRatioSurge() | `api ka10022` | guide |
| ka10023 | 거래량급증요청 | /api/dostk/rkinfo | getDomesticVolumeSurge() | `rank volume-surge` | guide+cli |
| ka10027 | 전일대비등락률상위요청 | /api/dostk/rkinfo | getDomesticPrevDayChangeRateTop() | `rank gainers`, `rank losers` | guide+cli+http |
| ka10029 | 예상체결등락률상위요청 | /api/dostk/rkinfo | getDomesticExpectedExecutionChangeRateTop() | `rank expected` | guide+cli |
| ka10030 | 당일거래량상위요청 | /api/dostk/rkinfo | getDomesticTodayVolumeTop() | `rank volume` | guide+cli |
| ka10031 | 전일거래량상위요청 | /api/dostk/rkinfo | getDomesticPrevVolumeTop() | `rank prev-volume` | guide+cli |
| ka10032 | 거래대금상위요청 | /api/dostk/rkinfo | getDomesticTradingValueTop() | `rank value` | guide+cli |
| ka10033 | 신용비율상위요청 | /api/dostk/rkinfo | getDomesticCreditRatioTop() | `rank credit-ratio` | guide+cli |
| ka10034 | 외인기간별매매상위요청 | /api/dostk/rkinfo | getDomesticForeignInvestorPeriodTradeTop() | `rank foreign-period` | guide+cli |
| ka10035 | 외인연속순매매상위요청 | /api/dostk/rkinfo | getDomesticForeignInvestorNetBuyStreakTop() | `rank foreign-streak` | guide+cli |
| ka10036 | 외인한도소진율증가상위 | /api/dostk/rkinfo | getDomesticForeignInvestorLimitExhaustionRateIncreaseTop() | `api ka10036` | guide |
| ka10037 | 외국계창구매매상위요청 | /api/dostk/rkinfo | getDomesticForeignBrokerTradeTop() | `api ka10037` | guide |
| ka10038 | 종목별증권사순위요청 | /api/dostk/rkinfo | getDomesticStockBrokerRank() | `api ka10038` | guide |
| ka10039 | 증권사별매매상위요청 | /api/dostk/rkinfo | getDomesticBrokerTradeTop() | `api ka10039` | guide |
| ka10040 | 당일주요거래원요청 | /api/dostk/rkinfo | getDomesticTodayMajorBrokers() | `api ka10040` | guide |
| ka10042 | 순매수거래원순위요청 | /api/dostk/rkinfo | getDomesticNetBuyBrokerRank() | `api ka10042` | guide |
| ka10053 | 당일상위이탈원요청 | /api/dostk/rkinfo | getDomesticTodayTopExitBrokers() | `api ka10053` | guide |
| ka10062 | 동일순매매순위요청 | /api/dostk/rkinfo | getDomesticSameDirectionNetTradeRank() | `api ka10062` | guide |
| ka10065 | 장중투자자별매매상위요청 | /api/dostk/rkinfo | getDomesticIntradayInvestorTradeTop() | `rank investor-intraday` | guide+cli |
| ka10098 | 시간외단일가등락율순위요청 (gone) | /api/dostk/rkinfo | getDomesticAfterHoursSinglePriceChangeRateRank() | `rank after-hours` | spec-file+cli |
| ka11310 | 애프터마켓등락률상위 | /api/dostk/rkinfo | getDomesticAfterMarketChangeRateTop() | `rank after-market` | guide+cli |
| ka11370 | KRX/NXT괴리율순위 | /api/dostk/rkinfo | getDomesticKrxNxtDisparityRank() | `rank krx-nxt-gap` | guide+cli |
| ka90009 | 외국인기관매매상위요청 | /api/dostk/rkinfo | getDomesticForeignInstitutionTradeTop() | `rank foreign-inst` | guide+cli |
| **국내주식 > 시세** (25) | | | | | |
| ka10004 | 주식호가요청 | /api/dostk/mrkcond | getDomesticStockQuote() | `market orderbook` | guide+cli |
| ka10005 | 주식일주월시분요청 | /api/dostk/mrkcond | getDomesticStockOhlcvByPeriod() | `api ka10005` | guide |
| ka10006 | 주식시분요청 | /api/dostk/mrkcond | getDomesticStockIntradayMinuteData() | `api ka10006` | guide |
| ka10007 | 시세표성정보요청 | /api/dostk/mrkcond | getDomesticStockMarketConditionInfo() | `api ka10007` | guide |
| ka10011 | 신주인수권전체시세요청 | /api/dostk/mrkcond | getDomesticSubscriptionRightsAllQuotes() | `api ka10011` | guide |
| ka10044 | 일별기관매매종목요청 | /api/dostk/mrkcond | getDomesticDailyInstitutionStockTrade() | `api ka10044` | guide |
| ka10045 | 종목별기관매매추이요청 | /api/dostk/mrkcond | getDomesticStockInstitutionTradeTrend() | `api ka10045` | guide |
| ka10046 | 체결강도추이시간별요청 | /api/dostk/mrkcond | getDomesticTradeStrengthTimeTrend() | `api ka10046` | guide |
| ka10047 | 체결강도추이일별요청 | /api/dostk/mrkcond | getDomesticTradeStrengthDailyTrend() | `api ka10047` | guide |
| ka10063 | 장중투자자별매매요청 | /api/dostk/mrkcond | getDomesticIntradayInvestorTrade() | `api ka10063` | guide |
| ka10066 | 장마감후투자자별매매요청 | /api/dostk/mrkcond | getDomesticAfterCloseInvestorTrade() | `api ka10066` | guide |
| ka10078 | 증권사별종목매매동향요청 | /api/dostk/mrkcond | getDomesticBrokerStockTradeTrend() | `api ka10078` | guide |
| ka10086 | 일별주가요청 | /api/dostk/mrkcond | getDomesticDailyStockPrice() | `market daily` | guide+cli |
| ka10087 | 시간외단일가요청 (gone) | /api/dostk/mrkcond | getDomesticAfterHoursSinglePrice() | `market after-hours` | spec-file+cli |
| ka50010 | 금현물체결추이 | /api/dostk/mrkcond | getDomesticGoldSpotTradeTrend() | `gold trades` | guide+cli |
| ka50012 | 금현물일별추이 | /api/dostk/mrkcond | getDomesticGoldSpotDailyTrend() | `api ka50012` | guide |
| ka50087 | 금현물예상체결 | /api/dostk/mrkcond | getDomesticGoldSpotExpectedExecution() | `api ka50087` | guide |
| ka50100 | 금현물 시세정보 | /api/dostk/mrkcond | getDomesticGoldSpotQuoteInfo() | `gold quote` | guide+cli |
| ka50101 | 금현물 호가 | /api/dostk/mrkcond | getDomesticGoldSpotQuote() | `gold orderbook` | guide+cli |
| ka90005 | 프로그램매매추이요청 시간대별 | /api/dostk/mrkcond | getDomesticProgramTradeIntradayTrend() | `api ka90005` | guide |
| ka90006 | 프로그램매매차익잔고추이요청 | /api/dostk/mrkcond | getDomesticProgramArbitrageBalanceTrend() | `api ka90006` | guide |
| ka90007 | 프로그램매매누적추이요청 | /api/dostk/mrkcond | getDomesticProgramTradeAccumulatedTrend() | `api ka90007` | guide |
| ka90008 | 종목시간별프로그램매매추이요청 | /api/dostk/mrkcond | getDomesticStockProgramIntradayTrend() | `api ka90008` | guide |
| ka90010 | 프로그램매매추이요청 일자별 | /api/dostk/mrkcond | getDomesticProgramTradeDailyTrend() | `api ka90010` | guide |
| ka90013 | 종목일별프로그램매매추이요청 | /api/dostk/mrkcond | getDomesticStockProgramDailyTrend() | `api ka90013` | guide |
| **국내주식 > 신용주문** (4) | | | | | |
| kt10006 | 신용 매수주문 (W) | /api/dostk/crdordr | buyDomesticCreditStock() | `order buy` | guide+unit |
| kt10007 | 신용 매도주문 (W) | /api/dostk/crdordr | sellDomesticCreditStock() | `order sell` | guide+unit |
| kt10008 | 신용 정정주문 (W) | /api/dostk/crdordr | modifyDomesticCreditStockOrder() | `order modify` | guide+unit |
| kt10009 | 신용 취소주문 (W) | /api/dostk/crdordr | cancelDomesticCreditStockOrder() | `order cancel` | guide+unit |
| **국내주식 > 업종** (6) | | | | | |
| ka10010 | 업종프로그램요청 | /api/dostk/sect | getDomesticSectorProgram() | `sector program` | guide+cli |
| ka10051 | 업종별투자자순매수요청 | /api/dostk/sect | getDomesticSectorInvestorNetBuy() | `sector investors` | guide+cli |
| ka20001 | 업종현재가요청 | /api/dostk/sect | getDomesticSectorPrice() | `sector price` | guide+cli |
| ka20002 | 업종별주가요청 | /api/dostk/sect | getDomesticSectorStockPrice() | `sector stocks` | guide+cli |
| ka20003 | 전업종지수요청 | /api/dostk/sect | getDomesticAllSectorIndices() | `sector all` | guide+cli |
| ka20009 | 업종현재가일별요청 | /api/dostk/sect | getDomesticSectorDailyPrice() | `sector daily` | guide+cli |
| **국내주식 > 조건검색** (4) | | | | | |
| ka10171 | 조건검색 목록조회 (WS) | /api/websocket | listDomesticConditionSearches() | `condition list` | guide+ws |
| ka10172 | 조건검색 요청 일반 (WS) | /api/websocket | requestDomesticConditionSearch() | `condition search` | guide+ws |
| ka10173 | 조건검색 요청 실시간 (WS) | /api/websocket | requestDomesticRealtimeConditionSearch() | `condition watch` | guide+ws |
| ka10174 | 조건검색 실시간 해제 (WS) | /api/websocket | stopDomesticRealtimeConditionSearch() | `condition watch` | guide+ws |
| **국내주식 > 종목정보** (32) | | | | | |
| ka00198 | 실시간종목조회순위 | /api/dostk/stkinfo | getDomesticRealtimeStockRank() | `rank most-viewed` | guide+cli |
| ka10001 | 주식기본정보요청 | /api/dostk/stkinfo | getDomesticStockInfo() | `market quote` | guide+cli+http |
| ka10002 | 주식거래원요청 | /api/dostk/stkinfo | getDomesticStockBrokers() | `market brokers` | guide+cli |
| ka10003 | 체결정보요청 | /api/dostk/stkinfo | getDomesticStockExecutionInfo() | `market trades` | guide+cli |
| ka10013 | 신용매매동향요청 | /api/dostk/stkinfo | getDomesticCreditTradeTrend() | `api ka10013` | guide |
| ka10015 | 일별거래상세요청 | /api/dostk/stkinfo | getDomesticDailyTradeDetail() | `api ka10015` | guide |
| ka10016 | 신고저가요청 | /api/dostk/stkinfo | getDomesticStockNewHighLowPrice() | `api ka10016` | guide |
| ka10017 | 상하한가요청 | /api/dostk/stkinfo | getDomesticUpperLowerLimitStocks() | `api ka10017` | guide |
| ka10018 | 고저가근접요청 | /api/dostk/stkinfo | getDomesticNearHighLowStocks() | `api ka10018` | guide |
| ka10019 | 가격급등락요청 | /api/dostk/stkinfo | getDomesticPriceSurgeDropStocks() | `api ka10019` | guide |
| ka10024 | 거래량갱신요청 | /api/dostk/stkinfo | getDomesticVolumeRecordUpdate() | `api ka10024` | guide |
| ka10025 | 매물대집중요청 | /api/dostk/stkinfo | getDomesticVolumeProfileCluster() | `api ka10025` | guide |
| ka10026 | 고저PER요청 | /api/dostk/stkinfo | getDomesticHighLowPerStocks() | `api ka10026` | guide |
| ka10028 | 시가대비등락률요청 | /api/dostk/stkinfo | getDomesticOpenPriceChangeRate() | `rank open-change` | guide+cli |
| ka10043 | 거래원매물대분석요청 | /api/dostk/stkinfo | getDomesticBrokerVolumeProfileAnalysis() | `api ka10043` | guide |
| ka10052 | 거래원순간거래량요청 | /api/dostk/stkinfo | getDomesticBrokerInstantVolume() | `api ka10052` | guide |
| ka10054 | 변동성완화장치발동종목요청 | /api/dostk/stkinfo | getDomesticViTriggeredStocks() | `api ka10054` | guide |
| ka10055 | 당일전일체결량요청 | /api/dostk/stkinfo | getDomesticTodayPrevTradeVolume() | `api ka10055` | guide |
| ka10058 | 투자자별일별매매종목요청 | /api/dostk/stkinfo | getDomesticInvestorDailyTradeStocks() | `api ka10058` | guide |
| ka10059 | 종목별투자자기관별요청 | /api/dostk/stkinfo | getDomesticStockInvestorByInstitution() | `market investors` | guide+cli |
| ka10061 | 종목별투자자기관별합계요청 | /api/dostk/stkinfo | getDomesticStockInvestorByInstitutionTotal() | `api ka10061` | guide |
| ka10084 | 당일전일체결요청 | /api/dostk/stkinfo | getDomesticTodayPrevTrades() | `api ka10084` | guide |
| ka10095 | 지정종목 정보요청 | /api/dostk/stkinfo | getDomesticWatchlistStockInfo() | `market quotes` | guide+cli |
| ka10099 | 종목정보 리스트 | /api/dostk/stkinfo | listDomesticStocks() | `market stocks` | guide+cli+http |
| ka10100 | 종목정보 조회 | /api/dostk/stkinfo | getDomesticStockDetail() | `market info` | guide+cli |
| ka10101 | 업종코드 리스트 | /api/dostk/stkinfo | listDomesticSectorCodes() | `sector codes` | guide+cli |
| ka10102 | 회원사 리스트 | /api/dostk/stkinfo | listDomesticBrokers() | `market members` | guide+cli |
| ka10103 | 종목메모 조회 | /api/dostk/stkinfo | getDomesticStockMemo() | `api ka10103` | guide+http |
| ka90003 | 프로그램순매수상위50요청 | /api/dostk/stkinfo | getDomesticProgramNetBuyTop50() | `api ka90003` | guide |
| ka90004 | 종목별프로그램매매현황요청 | /api/dostk/stkinfo | getDomesticStockProgramTradeStatus() | `api ka90004` | guide |
| kt20016 | 신용융자 가능종목요청 | /api/dostk/stkinfo | getDomesticCreditLoanableStocks() | `api kt20016` | guide |
| kt20017 | 신용융자 가능문의 | /api/dostk/stkinfo | checkDomesticCreditLoanable() | `market credit-loanable` | guide+cli |
| **국내주식 > 주문** (17) | | | | | |
| kt03311 | 예약 매수주문 (W) | /api/dostk/ordr | reserveDomesticStockBuy() | `reserve buy` | guide+cli+unit+http |
| kt03312 | 예약 매도주문 (W) | /api/dostk/ordr | reserveDomesticStockSell() | `reserve sell` | guide+cli+unit |
| kt03313 | 예약주문 취소 (W) | /api/dostk/ordr | cancelDomesticReservedOrder() | `reserve cancel` | guide+cli+unit+http |
| kt03315 | 신용/대출예약 매수주문 (W) | /api/dostk/ordr | reserveDomesticCreditBuy() | `reserve buy` | guide+unit |
| kt03316 | 신용/대출예약 매도주문 (W) | /api/dostk/ordr | reserveDomesticCreditSell() | `reserve sell` | guide+unit |
| kt03317 | 일자별 예약 조회 | /api/dostk/ordr | getDomesticReservedOrdersByDate() | `reserve daily` | guide+cli |
| kt03318 | 예약내역 조회 | /api/dostk/ordr | getDomesticReservedOrderHistory() | `reserve list` | guide+cli |
| kt03320 | 예약주문 단가 정정 (W) | /api/dostk/ordr | modifyDomesticReservedOrderPrice() | `reserve modify-price` | guide+cli+unit+http |
| kt03321 | 기간예약주문 종료일자 정정 (W) | /api/dostk/ordr | modifyDomesticReservedOrderEndDate() | `reserve modify-end` | guide+cli+unit+http |
| kt10000 | 주식 매수주문 (W) | /api/dostk/ordr | buyDomesticStock() | `order buy` | guide+cli+unit+http |
| kt10001 | 주식 매도주문 (W) | /api/dostk/ordr | sellDomesticStock() | `order sell` | guide+cli+unit+http |
| kt10002 | 주식 정정주문 (W) | /api/dostk/ordr | modifyDomesticStockOrder() | `order modify` | guide+cli+unit |
| kt10003 | 주식 취소주문 (W) | /api/dostk/ordr | cancelDomesticStockOrder() | `order cancel` | guide+cli+unit+http |
| kt50000 | 금현물 매수주문 (W) | /api/dostk/ordr | buyDomesticGoldSpot() | `gold buy` | guide+cli+unit |
| kt50001 | 금현물 매도주문 (W) | /api/dostk/ordr | sellDomesticGoldSpot() | `gold sell` | guide+cli+unit |
| kt50002 | 금현물 정정주문 (W) | /api/dostk/ordr | modifyDomesticGoldSpotOrder() | `gold modify` | guide+cli |
| kt50003 | 금현물 취소주문 (W) | /api/dostk/ordr | cancelDomesticGoldSpotOrder() | `gold cancel` | guide+cli+unit |
| **국내주식 > 차트** (27) | | | | | |
| ka10060 | 종목별투자자기관별차트요청 | /api/dostk/chart | getDomesticStockInvestorByInstitutionChart() | `api ka10060` | guide |
| ka10064 | 장중투자자별매매차트요청 | /api/dostk/chart | getDomesticIntradayInvestorTradeChart() | `api ka10064` | guide |
| ka10079 | 주식틱차트조회요청 | /api/dostk/chart | getDomesticStockTickChart() | `market candles` | guide+cli+unit |
| ka10080 | 주식분봉차트조회요청 | /api/dostk/chart | getDomesticStockMinuteChart() | `market candles` | guide+cli+unit+http |
| ka10081 | 주식일봉차트조회요청 | /api/dostk/chart | getDomesticStockDailyChart() | `market candles` | guide+cli+unit+http |
| ka10082 | 주식주봉차트조회요청 | /api/dostk/chart | getDomesticStockWeeklyChart() | `market candles` | guide+cli+unit |
| ka10083 | 주식월봉차트조회요청 | /api/dostk/chart | getDomesticStockMonthlyChart() | `market candles` | guide+cli |
| ka10094 | 주식년봉차트조회요청 | /api/dostk/chart | getDomesticStockYearlyChart() | `market candles` | guide+cli+unit |
| ka11079 | 주식틱차트정규장조회요청 | /api/dostk/chart | getDomesticStockRegularTickChart() | `market candles` | guide+cli+unit |
| ka11080 | 주식분봉차트정규장조회요청 | /api/dostk/chart | getDomesticStockRegularMinuteChart() | `market candles --regular` | guide+cli+unit |
| ka11081 | 주식일봉차트정규장조회요청 | /api/dostk/chart | getDomesticStockRegularDailyChart() | `market candles --regular` | guide+cli+unit+http |
| ka11082 | 주식주봉차트정규장조회요청 | /api/dostk/chart | getDomesticStockRegularWeeklyChart() | `market candles --regular` | guide+cli+unit |
| ka11083 | 주식월봉차트정규장조회요청 | /api/dostk/chart | getDomesticStockRegularMonthlyChart() | `market candles --regular` | guide+cli+unit |
| ka11094 | 주식년봉차트정규장조회요청 | /api/dostk/chart | getDomesticStockRegularYearlyChart() | `market candles` | guide+cli+unit |
| ka20004 | 업종틱차트조회요청 | /api/dostk/chart | getDomesticSectorTickChart() | `sector candles` | guide+cli |
| ka20005 | 업종분봉조회요청 | /api/dostk/chart | getDomesticSectorMinuteChart() | `sector candles` | guide+cli+http |
| ka20006 | 업종일봉조회요청 | /api/dostk/chart | getDomesticSectorDailyChart() | `sector candles` | guide+cli+unit |
| ka20007 | 업종주봉조회요청 | /api/dostk/chart | getDomesticSectorWeeklyChart() | `sector candles` | guide+cli |
| ka20008 | 업종월봉조회요청 | /api/dostk/chart | getDomesticSectorMonthlyChart() | `sector candles` | guide+cli |
| ka20019 | 업종년봉조회요청 | /api/dostk/chart | getDomesticSectorYearlyChart() | `sector candles` | guide+cli+unit |
| ka50079 | 금현물틱차트조회요청 | /api/dostk/chart | getDomesticGoldSpotTickChart() | `api ka50079` | guide |
| ka50080 | 금현물분봉차트조회요청 | /api/dostk/chart | getDomesticGoldSpotMinuteChart() | `api ka50080` | guide |
| ka50081 | 금현물일봉차트조회요청 | /api/dostk/chart | getDomesticGoldSpotDailyChart() | `api ka50081` | guide |
| ka50082 | 금현물주봉차트조회요청 | /api/dostk/chart | getDomesticGoldSpotWeeklyChart() | `api ka50082` | guide |
| ka50083 | 금현물월봉차트조회요청 | /api/dostk/chart | getDomesticGoldSpotMonthlyChart() | `api ka50083` | guide |
| ka50091 | 금현물당일틱차트조회요청 | /api/dostk/chart | getDomesticGoldSpotTodayTickChart() | `api ka50091` | guide |
| ka50092 | 금현물당일분봉차트조회요청 | /api/dostk/chart | getDomesticGoldSpotTodayMinuteChart() | `api ka50092` | guide |
| **국내주식 > 테마** (5) | | | | | |
| ka06550 | 인포스탁 섹터 구성종목 조회 | /api/dostk/thme | getDomesticInfostockSectorStocks() | `theme infostock-sector` | guide+cli |
| ka10106 | 인포스탁 테마코드 리스트 조회 | /api/dostk/thme | listDomesticInfostockThemes() | `theme infostock-list` | guide+cli |
| ka10107 | 인포스탁 테마상세 종목리스트 조회 | /api/dostk/thme | getDomesticInfostockThemeStocks() | `theme infostock` | guide+cli |
| ka90001 | 테마그룹별요청 | /api/dostk/thme | getDomesticThemeGroups() | `theme list` | guide+cli |
| ka90002 | 테마구성종목요청 | /api/dostk/thme | getDomesticThemeStocks() | `theme stocks` | guide+cli |
| **국내주식 > ELW** (11) | | | | | |
| ka10048 | ELW일별민감도지표요청 | /api/dostk/elw | getDomesticElwDailySensitivityIndicator() | `api ka10048` | guide |
| ka10050 | ELW민감도지표요청 | /api/dostk/elw | getDomesticElwSensitivityIndicator() | `api ka10050` | guide |
| ka30001 | ELW가격급등락요청 | /api/dostk/elw | getDomesticElwPriceSurgeDrop() | `api ka30001` | guide |
| ka30002 | 거래원별ELW순매매상위요청 | /api/dostk/elw | getDomesticBrokerElwNetBuyTop() | `api ka30002` | guide |
| ka30003 | ELWLP보유일별추이요청 | /api/dostk/elw | getDomesticElwLpDailyHoldingTrend() | `api ka30003` | guide |
| ka30004 | ELW괴리율요청 | /api/dostk/elw | getDomesticElwDisparityRate() | `api ka30004` | guide |
| ka30005 | ELW조건검색요청 | /api/dostk/elw | searchDomesticElwByCondition() | `api ka30005` | guide |
| ka30009 | ELW등락율순위요청 | /api/dostk/elw | getDomesticElwChangeRateRank() | `api ka30009` | guide |
| ka30010 | ELW잔량순위요청 | /api/dostk/elw | getDomesticElwRemainingOrderRank() | `api ka30010` | guide |
| ka30011 | ELW근접율요청 | /api/dostk/elw | getDomesticElwProximityRate() | `api ka30011` | guide |
| ka30012 | ELW종목상세정보요청 | /api/dostk/elw | getDomesticElwDetail() | `market elw` | guide+cli |
| **국내주식 > ETF** (9) | | | | | |
| ka40001 | ETF수익율요청 | /api/dostk/etf | getDomesticEtfReturnRate() | `api ka40001` | guide |
| ka40002 | ETF종목정보요청 | /api/dostk/etf | getDomesticEtfInfo() | `market etf` | guide+cli |
| ka40003 | ETF일별추이요청 | /api/dostk/etf | getDomesticEtfDailyTrend() | `api ka40003` | guide |
| ka40004 | ETF전체시세요청 | /api/dostk/etf | getDomesticEtfAllQuotes() | `api ka40004` | guide |
| ka40006 | ETF시간대별추이요청 | /api/dostk/etf | getDomesticEtfIntradayTrend() | `api ka40006` | guide |
| ka40007 | ETF시간대별체결요청 | /api/dostk/etf | getDomesticEtfIntradayTrades() | `api ka40007` | guide |
| ka40008 | ETF일자별체결요청 | /api/dostk/etf | getDomesticEtfTradesByDate() | `api ka40008` | guide |
| ka40009 | ETF시간대별NAV현황 | /api/dostk/etf | getDomesticEtfIntradayNavStatus() | `api ka40009` | guide |
| ka40010 | ETF시간대별수급현황 | /api/dostk/etf | getDomesticEtfIntradaySupplyDemandStatus() | `api ka40010` | guide |
| **미국주식 > 계좌** (28) | | | | | |
| usa21670 | 미국주식 일별계좌수익률현황 | /api/us/acnt | getOverseasDailyAccountReturnRate() | `api usa21670` | guide |
| usa21680 | 미국주식 월별계좌수익률현황 | /api/us/acnt | getOverseasMonthlyAccountReturnRate() | `api usa21680` | guide |
| usa21690 | 미국주식 연도별계좌수익률현황 | /api/us/acnt | getOverseasYearlyAccountReturnRate() | `api usa21690` | guide |
| usa21730 | 미국주식 일별종목수익률현황 | /api/us/acnt | getOverseasDailyStockReturnRate() | `api usa21730` | guide |
| usa21731 | 미국주식 월별종목수익률현황 | /api/us/acnt | getOverseasMonthlyStockReturnRate() | `api usa21731` | guide |
| usa21732 | 미국주식 연도별종목수익률현황 | /api/us/acnt | getOverseasYearlyStockReturnRate() | `api usa21732` | guide |
| ust21050 | 미국주식 원장 미체결 | /api/us/acnt | listOverseasOpenOrders() | `us orders` | guide+cli |
| ust21070 | 미국주식 원장잔고확인 | /api/us/acnt | getOverseasLedgerBalance() | `us balance` | guide+cli |
| ust21100 | 미국주식 거래내역 | /api/us/acnt | getOverseasTransactionHistory() | `api ust21100` | guide |
| ust21110 | 해외주식 예수금 | /api/us/acnt | getOverseasDeposit() | `us cash` | guide+cli |
| ust21111 | 원화출금가능 금액 조회(원화대용 포함) | /api/us/acnt | getOverseasKrwWithdrawableAmount() | `api ust21111` | guide |
| ust21120 | 통화별 예수금 및 증권 평가금현황 | /api/us/acnt | getOverseasDepositAndValuationByCurrency() | `api ust21120` | guide |
| ust21121 | 해외증권 원장 평가금액현황 | /api/us/acnt | getOverseasLedgerValuation() | `api ust21121` | guide |
| ust21131 | 해외증권 특정일 평가금액 | /api/us/acnt | getOverseasValuationByDate() | `api ust21131` | guide |
| ust21132 | 특정일 통화별 예수금 및 증권 평가금 | /api/us/acnt | getOverseasDepositAndValuationByCurrencyOnDate() | `api ust21132` | guide |
| ust21150 | 미국주식 일별 주문체결내역 | /api/us/acnt | getOverseasDailyOrderFills() | `us history` | guide+cli |
| ust21160 | 미국주식 예수금 상세 | /api/us/acnt | getOverseasDepositDetail() | `us deposit` | guide+cli |
| ust21170 | 미국주식 당일 종목별 실현손익 | /api/us/acnt | getOverseasTodayRealizedPnlByStock() | `api ust21170` | guide |
| ust21180 | 미국주식 기간별 주문내역 | /api/us/acnt | getOverseasOrdersByPeriod() | `api ust21180` | guide |
| ust21510 | 미국주식 당일 주문체결 확인 | /api/us/acnt | getOverseasTodayOrderFills() | `us fills` | guide+cli |
| ust21530 | 미국주식 실현손익 | /api/us/acnt | getOverseasRealizedPnl() | `us pnl` | guide+cli |
| ust21610 | 미국주식 당일매매 | /api/us/acnt | getOverseasTodayTrades() | `api ust21610` | guide |
| ust21620 | 미국주식 당일매매정리 | /api/us/acnt | getOverseasTodayTradeSummary() | `api ust21620` | guide |
| ust21630 | 미국주식 당일 실현손익 | /api/us/acnt | getOverseasTodayRealizedPnl() | `api ust21630` | guide |
| ust21640 | 미국주식 일별 종목별 실현손익 | /api/us/acnt | getOverseasRealizedPnlByDateAndStock() | `api ust21640` | guide |
| ust21650 | 미국주식 기간별 수익률 현황 | /api/us/acnt | getOverseasReturnRateByPeriod() | `api ust21650` | guide |
| ust21660 | 미국주식 일별 실현손익 | /api/us/acnt | getOverseasDailyRealizedPnl() | `api ust21660` | guide |
| ust21661 | 미국주식 월별 실현손익 | /api/us/acnt | getOverseasMonthlyRealizedPnl() | `api ust21661` | guide |
| **미국주식 > 관심종목** (2) | | | | | |
| usa20200 | 미국주식 관심종목 그룹 리스트 조회 | /api/us/watchlist | getOverseasWatchlistGroups() | `api usa20200` | guide |
| usa20201 | 미국주식 관심종목 그룹 상세 조회 | /api/us/watchlist | getOverseasWatchlistGroupDetail() | `api usa20201` | guide |
| **미국주식 > 순위정보** (35) | | | | | |
| usa01980 | 미국주식 실시간 종목 조회 순위 | /api/us/rkinfo | getOverseasRealtimeStockViewRank() | `api usa01980` | guide |
| usa01990 | 미국주식 관심종목 등록 상위 | /api/us/rkinfo | getOverseasWatchlistRegistrationTop() | `api usa01990` | guide |
| usa20510 | 미국주식 기간별 등락률상위(주식/업종) | /api/us/rkinfo | getOverseasChangeRateTopByPeriod() | `api usa20510` | guide |
| usa20511 | 미국주식 기간별 등락률상위(ETF) | /api/us/rkinfo | getOverseasChangeRateTopByPeriodEtf() | `api usa20511` | guide |
| usa20512 | 미국주식 기간별 등락률상위(관심종목) | /api/us/rkinfo | getOverseasChangeRateTopByPeriodWatchlist() | `api usa20512` | guide+http |
| usa20530 | 미국주식 당일 거래량 상위(주식/업종) | /api/us/rkinfo | getOverseasTodayVolumeTop() | `api usa20530` | guide |
| usa20531 | 미국주식 당일 거래량 상위(ETF) | /api/us/rkinfo | getOverseasTodayVolumeTopEtf() | `api usa20531` | guide |
| usa20540 | 미국주식 당일 거래대금 상위(주식/업종) | /api/us/rkinfo | getOverseasTodayTradeValueTop() | `api usa20540` | guide |
| usa20541 | 미국주식 당일 거래대금 상위(ETF) | /api/us/rkinfo | getOverseasTodayTradeValueTopEtf() | `api usa20541` | guide |
| usa20550 | 미국주식 시가총액상위(주식/업종) | /api/us/rkinfo | getOverseasMarketCapTop() | `api usa20550` | guide |
| usa20551 | 미국주식 시가총액상위(ETF) | /api/us/rkinfo | getOverseasMarketCapTopEtf() | `api usa20551` | guide |
| usa20880 | 키움 거래 상위 종목(미국주식) | /api/us/rkinfo | getOverseasKiwoomTradeTop() | `api usa20880` | guide |
| usa20881 | 키움 거래 상위 종목(미국 ETF) | /api/us/rkinfo | getOverseasKiwoomTradeTopEtf() | `api usa20881` | guide |
| usa20910 | 미국주식 전일대비 등락률상위(주식/업종) | /api/us/rkinfo | getOverseasChangeRateTopVsPrevDay() | `api usa20910` | guide |
| usa20911 | 미국주식 전일대비 등락률상위(ETF) | /api/us/rkinfo | getOverseasChangeRateTopVsPrevDayEtf() | `api usa20911` | guide |
| usa20920 | 미국주식 시가대비 등락률상위(주식/업종) | /api/us/rkinfo | getOverseasChangeRateTopVsOpen() | `api usa20920` | guide |
| usa20921 | 미국주식 시가대비 등락률상위(ETF) | /api/us/rkinfo | getOverseasChangeRateTopVsOpenEtf() | `api usa20921` | guide |
| usa20922 | 미국주식 시가대비 등락률상위(관심종목) | /api/us/rkinfo | getOverseasChangeRateTopVsOpenWatchlist() | `api usa20922` | guide |
| usa20940 | 미국주식 누적 등락률 상위(주식/업종) | /api/us/rkinfo | getOverseasCumulativeChangeRateTop() | `api usa20940` | guide |
| usa20941 | 미국주식 누적 등락률 상위(ETF) | /api/us/rkinfo | getOverseasCumulativeChangeRateTopEtf() | `api usa20941` | guide |
| usa20960 | 미국주식 전일 거래상위(주식/업종) | /api/us/rkinfo | getOverseasPrevDayTradeTop() | `api usa20960` | guide |
| usa20961 | 미국주식 전일 거래상위(ETF) | /api/us/rkinfo | getOverseasPrevDayTradeTopEtf() | `api usa20961` | guide |
| usa24110 | 미국주식 최고최저가대비 상승하락(주식/업종) | /api/us/rkinfo | getOverseasHighLowPriceRiseFall() | `api usa24110` | guide |
| usa24111 | 미국주식 최고최저가대비 상승하락(ETF) | /api/us/rkinfo | getOverseasHighLowPriceRiseFallEtf() | `api usa24111` | guide |
| usa24120 | 미국주식 특정일자 상승/하락 (주식/업종) | /api/us/rkinfo | getOverseasRiseFallByDate() | `api usa24120` | guide |
| usa24121 | 미국주식 특정일자 상승/하락(ETF) | /api/us/rkinfo | getOverseasRiseFallByDateEtf() | `api usa24121` | guide |
| usa24150 | 미국주식 회전율 상위(주식/업종) | /api/us/rkinfo | getOverseasTurnoverRateTop() | `api usa24150` | guide |
| usa24151 | 미국주식 회전율 상위(ETF) | /api/us/rkinfo | getOverseasTurnoverRateTopEtf() | `api usa24151` | guide |
| usa24160 | 미국주식 연속상승/하락 순위(주식/업종) | /api/us/rkinfo | getOverseasConsecutiveRiseFallRank() | `api usa24160` | guide |
| usa24161 | 미국주식 연속상승/하락 순위(ETF) | /api/us/rkinfo | getOverseasConsecutiveRiseFallRankEtf() | `api usa24161` | guide |
| usa24162 | 미국주식 연속상승/하락 순위(관심종목) | /api/us/rkinfo | getOverseasConsecutiveRiseFallRankWatchlist() | `api usa24162` | guide |
| usa24200 | 미국주식 호가잔량상위(주식/업종) | /api/us/rkinfo | getOverseasOrderBookDepthTop() | `api usa24200` | guide |
| usa24201 | 미국주식 호가잔량상위(ETF) | /api/us/rkinfo | getOverseasOrderBookDepthTopEtf() | `api usa24201` | guide |
| usa24290 | 미국주식 주간거래 괴리율 상위(주식/업종) | /api/us/rkinfo | getOverseasDaySessionDisparityTop() | `api usa24290` | guide |
| usa24291 | 미국주식 주간거래 괴리율 상위(ETF) | /api/us/rkinfo | getOverseasDaySessionDisparityTopEtf() | `api usa24291` | guide |
| **미국주식 > 시세** (5) | | | | | |
| usa20100 | 미국주식 현재가 종목정보 | /api/us/mrkcond | getOverseasStockQuote() | `us quote` | guide+cli |
| usa20101 | 미국주식 현재가 10호가 | /api/us/mrkcond | getOverseasOrderBook() | `us orderbook` | guide+cli |
| usa20150 | 미국주식 상세 체결내역 | /api/us/mrkcond | getOverseasStockTradeDetails() | `us trades` | guide+cli |
| usa20151 | 미국주식 일별 체결내역 | /api/us/mrkcond | getOverseasStockDailyFills() | `api usa20151` | guide |
| usa20590 | 미국주식 일별주가 | /api/us/mrkcond | getOverseasStockDailyPrice() | `us daily` | guide+cli |
| **미국주식 > 업종** (2) | | | | | |
| usa23000 | 미국주식 업종별 기간별 수익률 조회 | /api/us/sect | getOverseasSectorPeriodReturns() | `api usa23000` | guide |
| usa23100 | 미국주식 업종별 등락률 상위/하위 조회 | /api/us/sect | getOverseasSectorChangeRateRank() | `api usa23100` | guide |
| **미국주식 > 조건검색** (4) | | | | | |
| usa20280 | 미국주식 조건검색 목록조회 (WS) | /api/websocket | listOverseasConditionSearches() | `condition list` | guide+ws |
| usa20281 | 미국주식 조건검색 요청 일반 (WS) | /api/websocket | requestOverseasConditionSearch() | `condition search` | guide+ws |
| usa20290 | 미국주식 조건검색 요청 실시간 (WS) | /api/websocket | requestOverseasRealtimeConditionSearch() | `condition watch` | guide+ws |
| usa20291 | 미국주식 조건검색 실시간 해제 (WS) | /api/websocket | stopOverseasRealtimeConditionSearch() | `condition watch` | guide+ws |
| **미국주식 > 종목정보** (34) | | | | | |
| usa10098 | 미국주식 거래소구분 조회 | /api/us/stkinfo | getOverseasExchangeTypes() | `us exchange` | guide+cli+http |
| usa10099 | 미국주식 종목리스트 | /api/us/stkinfo | getOverseasStockList() | `us stocks` | guide+cli |
| usa10100 | 미국주식 종목 조회 | /api/us/stkinfo | getOverseasStockInfo() | `us info` | guide+cli+http |
| usa10101 | 미국주식 업종리스트 | /api/us/stkinfo | getOverseasSectorList() | `api usa10101` | guide |
| usa10102 | 미국지수 리스트 | /api/us/stkinfo | getOverseasIndexList() | `api usa10102` | guide |
| usa10103 | 미국주식 종목메모 조회 | /api/us/stkinfo | getOverseasStockMemo() | `api usa10103` | guide |
| usa10104 | 미국 ETF,ETN 리스트 | /api/us/stkinfo | getOverseasEtfEtnList() | `api usa10104` | guide |
| usa10105 | 미국 ETF 카테고리 리스트 | /api/us/stkinfo | getOverseasEtfCategoryList() | `api usa10105` | guide |
| usa20520 | 미국주식 거래량급등락(주식/업종) | /api/us/stkinfo | getOverseasVolumeSurgeDrop() | `api usa20520` | guide |
| usa20521 | 미국주식 거래량급등락(ETF) | /api/us/stkinfo | getOverseasVolumeSurgeDropEtf() | `api usa20521` | guide |
| usa20570 | 미국주식 가격대별주가(주식/업종) | /api/us/stkinfo | getOverseasPriceByBand() | `api usa20570` | guide |
| usa20571 | 미국주식 가격대별주가(ETF) | /api/us/stkinfo | getOverseasPriceByBandEtf() | `api usa20571` | guide |
| usa20930 | 미국주식 가격급등락(주식/업종) | /api/us/stkinfo | getOverseasPriceSurgeDrop() | `api usa20930` | guide |
| usa20931 | 미국주식 가격급등락(ETF) | /api/us/stkinfo | getOverseasPriceSurgeDropEtf() | `api usa20931` | guide |
| usa20932 | 미국주식 가격급등락(관심종목) | /api/us/stkinfo | getOverseasPriceSurgeDropWatchlist() | `api usa20932` | guide |
| usa20970 | 미국주식 고가/저가 접근(주식/업종) | /api/us/stkinfo | getOverseasHighLowProximity() | `api usa20970` | guide |
| usa20971 | 미국주식 고가/저가 접근(ETF) | /api/us/stkinfo | getOverseasHighLowProximityEtf() | `api usa20971` | guide |
| usa20972 | 미국주식 고가/저가 접근(관심종목) | /api/us/stkinfo | getOverseasHighLowProximityWatchlist() | `api usa20972` | guide |
| usa23400 | 미국주식 거래량갱신(주식/업종) | /api/us/stkinfo | getOverseasVolumeRenewal() | `api usa23400` | guide |
| usa23401 | 미국주식 거래량갱신(ETF) | /api/us/stkinfo | getOverseasVolumeRenewalEtf() | `api usa23401` | guide |
| usa23402 | 미국주식 거래량갱신(관심종목) | /api/us/stkinfo | getOverseasVolumeRenewalWatchlist() | `api usa23402` | guide |
| usa24100 | 미국주식 신고가/신저가(주식/업종) | /api/us/stkinfo | getOverseasNewHighLow() | `api usa24100` | guide |
| usa24101 | 미국주식 신고가/신저가(ETF) | /api/us/stkinfo | getOverseasNewHighLowEtf() | `api usa24101` | guide |
| usa24140 | 미국주식 갭상승/갭하락(주식/업종) | /api/us/stkinfo | getOverseasGapUpDown() | `api usa24140` | guide |
| usa24141 | 미국주식 갭상승/갭하락(ETF) | /api/us/stkinfo | getOverseasGapUpDownEtf() | `api usa24141` | guide |
| usa24210 | 미국주식 잔량률급증(주식/업종) | /api/us/stkinfo | getOverseasRemainingOrderRatioSurge() | `api usa24210` | guide |
| usa24211 | 미국주식 잔량률급증(ETF) | /api/us/stkinfo | getOverseasRemainingOrderRatioSurgeEtf() | `api usa24211` | guide |
| usa24220 | 미국주식 매물대집중(주식/업종) | /api/us/stkinfo | getOverseasSupplyConcentration() | `api usa24220` | guide |
| usa24221 | 미국주식 매물대집중(ETF) | /api/us/stkinfo | getOverseasSupplyConcentrationEtf() | `api usa24221` | guide |
| usa26410 | 미국주식 연도별 등락률(종목) | /api/us/stkinfo | getOverseasYearlyChangeRate() | `api usa26410` | guide |
| usa26411 | 미국주식 연도별 업종별 종목등락률 | /api/us/stkinfo | getOverseasYearlyChangeRateBySector() | `api usa26411` | guide |
| usa26412 | 미국주식 연도별 ETF 카테고리별 종목등락률 | /api/us/stkinfo | getOverseasYearlyChangeRateByEtfCategory() | `api usa26412` | guide |
| usa26413 | 미국주식 연도별 등락률(업종) | /api/us/stkinfo | getOverseasYearlySectorChangeRate() | `api usa26413` | guide |
| usa26414 | 미국주식 연도별 등락률(ETF) | /api/us/stkinfo | getOverseasYearlyChangeRateEtf() | `api usa26414` | guide |
| **미국주식 > 주문** (10) | | | | | |
| ust20000 | 미국주식 매수 주문 (W) | /api/us/ordr | buyOverseasStock() | `us buy` | guide+cli+unit |
| ust20001 | 미국주식 매도 주문 (W) | /api/us/ordr | sellOverseasStock() | `us sell` | guide+cli+unit |
| ust20002 | 미국주식 정정 주문 (W) | /api/us/ordr | modifyOverseasStockOrder() | `us modify` | guide+cli+unit |
| ust20003 | 미국주식 취소 주문 (W) | /api/us/ordr | cancelOverseasStockOrder() | `us cancel` | guide+cli+unit |
| ust21200 | 미국주식 예약 매수주문 (W) | /api/us/ordr | reserveOverseasStockBuy() | `us reserve buy` | guide+cli+unit+http |
| ust21201 | 미국주식 예약 매도주문 (W) | /api/us/ordr | reserveOverseasStockSell() | `us reserve sell` | guide+cli+unit |
| ust21203 | 미국주식 예약주문 취소 (W) | /api/us/ordr | cancelOverseasReservedOrder() | `us reserve cancel` | guide+cli+unit+http |
| ust21204 | 미국주식 일자별 예약내역 조회 | /api/us/ordr | getOverseasReservedOrdersByDate() | `us reserve daily` | guide+cli |
| ust21205 | 미국주식 예약주문 내역조회 | /api/us/ordr | getOverseasReservedOrderHistory() | `us reserve list` | guide+cli |
| ust31490 | 미국주식 주문가능수량(종목/증거금률별) | /api/us/ordr | getOverseasOrderableQuantity() | `us orderable` | guide+cli |
| **미국주식 > 차트** (7) | | | | | |
| usa06010 | 미국주식 틱 차트 | /api/us/chart | getOverseasStockTickChart() | `us candles` | guide+cli+unit |
| usa06011 | 미국주식 분 차트 | /api/us/chart | getOverseasStockMinuteChart() | `us candles` | guide+cli+unit |
| usa06012 | 미국주식 일 차트 | /api/us/chart | getOverseasStockDailyChart() | `us candles` | guide+cli |
| usa06013 | 미국주식 주 차트 | /api/us/chart | getOverseasStockWeeklyChart() | `us candles` | guide+cli |
| usa06014 | 미국주식 월 차트 | /api/us/chart | getOverseasStockMonthlyChart() | `us candles` | guide+cli |
| usa06015 | 미국주식 년 차트 | /api/us/chart | getOverseasStockYearlyChart() | `us candles` | guide+cli |
| usa06016 | 미국주식 분기 차트 | /api/us/chart | getOverseasStockQuarterlyChart() | `us candles` | guide+cli+unit |
| **미국주식 > 투자정보** (1) | | | | | |
| usa24300 | 미국주식 리서치(미국주식/ETF) | /api/us/invtinfo | getOverseasResearch() | `api usa24300` | guide |
| **미국주식 > 환전** (3) | | | | | |
| ust31300 | 환전 예상 금액 조회 | /api/us/exchange | getOverseasExchangeEstimate() | `us fx-estimate` | guide+cli |
| ust31301 | 환율 조회 | /api/us/exchange | getOverseasExchangeRate() | `us fx-rate` | guide+cli |
| ust31302 | 환전 신청 (W) | /api/us/exchange | requestOverseasCurrencyExchange() | `us fx-exchange` | guide+cli |

## Realtime types (WebSocket REG `type`, `wss://api.kiwoom.com:10000/api/websocket`)

All verified **guide** (FID names from the guide export) + **ws** for the protocol (`realtime.test.ts`: LOGIN, PING
echo, REG/REMOVE shape, REAL fan-out with FID decoding, SYSTEM, reconnect + restore). `02` / `S2` are not REG types:
they are pushed after `CNSRREQ`/`GCNSRREQ` with `search_type 1` (documented in the ka10173 / usa20290 examples);
`stream subscribe -t 02` is rejected with a pointer to `condition watch`.

| type | name | market | item | FIDs | CLI |
|---|---|---|---|---|---|
| 00 | 주문체결 | domestic | account | 34 | `stream subscribe -t 00`, `stream orders` |
| 04 | 잔고 | domestic | account | 27 | `stream subscribe -t 04`, `stream balance` |
| 0A | 주식기세 | domestic | item | 19 | `stream subscribe -t 0A` |
| 0B | 주식체결 | domestic | item | 43 | `stream subscribe -t 0B`, `stream trades` |
| 0C | 주식우선호가 | domestic | item | 2 | `stream subscribe -t 0C`, `stream best-quote` |
| 0D | 주식호가잔량 | domestic | item | 139 | `stream subscribe -t 0D`, `stream orderbook` |
| 0E | 주식시간외호가 | domestic | item | 5 | `stream subscribe -t 0E` |
| 0F | 주식당일거래원 | domestic | item | 57 | `stream subscribe -t 0F`, `stream brokers` |
| 0g | 주식종목정보 | domestic | item | 10 | `stream subscribe -t 0g` |
| 0G | ETF NAV | domestic | item | 12 | `stream subscribe -t 0G` |
| 0H | 주식예상체결 | domestic | item | 7 | `stream subscribe -t 0H`, `stream expected` |
| 0I | 국제금환산가격 | domestic | item | 4 | `stream subscribe -t 0I` |
| 0J | 업종지수 | domestic | item | 12 | `stream subscribe -t 0J`, `stream sector` |
| 0m | ELW 이론가 | domestic | item | 10 | `stream subscribe -t 0m` |
| 0s | 장시작시간 | domestic | item | 3 | `stream subscribe -t 0s`, `stream market-status` |
| 0u | ELW 지표 | domestic | item | 6 | `stream subscribe -t 0u` |
| 0U | 업종등락 | domestic | item | 14 | `stream subscribe -t 0U` |
| 0w | 종목프로그램매매 | domestic | item | 14 | `stream subscribe -t 0w`, `stream program` |
| 1h | VI발동/해제 | domestic | item | 19 | `stream subscribe -t 1h`, `stream vi` |
| F4 | 미국주식 실시간 주문 확인 | us | account | 19 | `stream subscribe -t F4`, `stream us-orders` |
| F5 | 미국주식 실시간 체결 | us | account | 36 | `stream subscribe -t F5`, `stream us-orders` |
| FE | 미국주식 실시간 체결가 | us | item | 18 | `stream subscribe -t FE`, `stream us-trades` |
| FT | 미국주식 10호가 | us | item | 65 | `stream subscribe -t FT`, `stream us-orderbook` |
| 02 | 조건검색 | domestic | item | 5 | `condition watch` |
| S2 | 조건검색 | us | item | 5 | `condition watch` |

## Not in the official docs

Behaviour the guide does not state; each item names its source (production observation, probe, the official SDK,
or design choice):

- **`return_code 20` = empty result** (`[2000] 관련자료가 없습니다`) for queries; a write answering 20 still throws.
  Source: production observation (`SOFT_EMPTY_CODES`). 20 is not in the guide's error table.
- **Auth retry**: on 8005 / 8031 / 8103 — top level, embedded as `[8005:…]` (REST) or `CODE=8005` (WebSocket) — clear the
  cached token, re-issue once and retry once. Source: the official SDK (`kiwoom/core/errors.py` `AUTH_RETRY_RETURN_CODES`,
  `client.py`, `ws_client.py`); the guide only lists the codes. The exact server formats were confirmed by probe:
  REST `{"return_code":3,"return_msg":"인증에 실패했습니다[8005:Token이 유효하지 않습니다]"}`, WebSocket LOGIN
  `{"return_code":805004,"return_msg":"… [CODE=8005, MESSAGE=Token이 유효하지 않습니다]"}` (probes 2026-12-05).
- **Embedded codes for everything else**: the guide's error table gives each code a `userIndcErrorCode` (8005→3,
  1700→5, 1511→2, 1904→7, …), so rate-limit detection and CLI hints read the embedded code first.
- **Rate-limit retry**: query TRs answered 1700/1701/1702 or HTTP 429 are retried twice with linear backoff (1 s, 2 s);
  orders, reservations, fractional orders, FX and revoke never retry. The guide publishes per-TR limits (in the
  table as `rateLimit`, shown by `spec show`). Source: heuristic (the guide gives no retry rule).
- **Page delay** 250 ms between continuation pages (`pageDelayMs`, `KIWOOM_PAGE_DELAY_MS`). Source:
  production observation (cont-yn bursts trip the limit); the official SDK uses 200 ms.
- **Token cache and refresh**: injectable store keyed by `env:sha256(appKey:secretKey)[:16]`, CLI file store
  `<config dir>/cache/kiwoom-token.json` (0600); re-issue 5 min before `expires_dt` (KST); unparseable expiry → assume
  12 h. Sources: design choice (12 h fallback), official SDK token store.
- **WebSocket recovery** (library default): native ping every 20 s, stale socket after 60 s without frames, reconnect
  with backoff and re-send every REG and condition watch (CNSRLST first). Source: design choice.
  CLI streams disable reconnect and stop on `--count`/`--duration`/SYSTEM/close.
- **Weekly chart list key `stk_stk_pole_chart_qry`** (the other periods use `stk_dt_…`, `stk_mth_…`, `stk_yr_…`) is
  read as the guide documents it. Not verified against a server answer: no chart TR was answered (that needs
  credentials).
- **Two legacy WebSocket paths** `/api/dostk/websocket` and `/api/us/websocket` (repo spec file) are
  still served — selectable with the `wsPath` client option (`KIWOOM_LEGACY_WS_PATHS`). Probe 2026-12-05: both accept
  a LOGIN frame; a bogus path does not complete the handshake.
- **ka10087 / ka10098** (시간외단일가요청 / 시간외단일가등락율순위요청) are in the repo spec file but no longer in the
  guide (absent from its menu, search and JSON export; the per-TR parameter endpoint still answers). Kept with
  `deprecated`; `market after-hours` / `rank after-hours` print a warning. `rank after-market` (ka11310) is the
  published after-market ranking.

## Exchange-specific semantics

- **Transport**: every TR is `POST <host><category path>` with headers `api-id`, `authorization: Bearer <token>`,
  `Content-Type: application/json;charset=UTF-8`; continuation request headers `cont-yn: Y` + `next-key` (response
  headers `cont-yn` / `next-key`; the server also sends `resp-cnt`, `user-data` — probe). Business errors arrive as
  HTTP 200 with `return_code` ≠ 0 → `ExchangeError(code, return_msg)`; `return_code` may be a number or a string.
- **Hosts**: real `https://api.kiwoom.com` / `wss://api.kiwoom.com:10000`; mock (모의투자) `https://mockapi.kiwoom.com`
  / `wss://mockapi.kiwoom.com:10000` — every TR has a mock domain in the guide, but mock trading is KRX only and answers
  8104 for unsupported APIs; mock needs its own app key (8030/8031 on a mismatch). Dry-run notes name the env
  ("REAL MONEY").
- **WebSocket**: one documented path `/api/websocket` for domestic and US realtime and condition search (the guide:
  realtime quotes for 200 items, domestic and US combined; realtime condition search for 10 conditions, at most 100
  items in a result). `LOGIN {token}` first; echo `PING`; REG `{grp_no, refresh, data:[{item[], type[]}]}`
  (`refresh 0` replaces the group, `1` adds); US items are
  `{jmcode, stex_tp}` objects and US REAL entries carry `stexTp` (kept on the event). A condition search
  (`CNSRREQ`, US `GCNSRREQ`) must follow a condition list (`CNSRLST` / `GCNSRLST`) on the same connection — the guide's
  ka10172/ka10173 note; `conditionSearch`, `conditionWatch` and `client.call('ka10172')` list first automatically.
  Domestic `stex_tp` is `K` (KRX) or `A` (통합, combined).
- **Symbols**: domestic 6-character KRX codes (`005930`, alphanumeric like `0088K0`; `A005930` accepted). Quote/chart
  TRs take venue suffixes `_NX` (NXT) / `_AL` (SOR); orders take `dmst_stex_tp` KRX | NXT | SOR (reservations KRX |
  NXT). US: tickers + `stex_tp` ND/NY/NA (looked up via usa10098 for reads when omitted; required for writes). Gold
  spot: `M04020000` (1 kg) / `M04020100` (100 g).
- **Units & precision**: all values are strings. Domestic orders: whole shares, whole-won prices. Fractional
  (소수점): buys are KRW amounts in 1,000-won steps (min 1,000), sells are quantities in 0.001-share steps; orders
  are pooled and executed 4×/day (10, 11, 13, 15 h) as market FOK; one order per stock/side per round. US: whole
  shares, USD decimal prices. Responses are sign-prefixed and zero-padded (`+0000070100`; the sign of a price is the
  change direction) — `kiwoomUnsigned()` / `kiwoomSignedNumber()` / `normalizeCandles()` strip them; sector index
  values are ×100 integers.
- **Order types** (`trde_tp`, kt10000/kt10001/kt10006/kt10007) — the guide's current list: 0 보통, 3 시장가,
  5 조건부지정가, 6 최유리, 7 최우선, 10/13/16 IOC, 20/23/26 FOK, 28 스톱지정가 (`cond_uv`), 29/30/31 중간가,
  40/46/47 GTP, 61 장시작전시간외, 81 장마감후시간외. CLI: `-t limit|market|best|priority|mid|conditional|stop-limit|
  pre-market|post-close` × `--tif ioc|fok|gtp`, or a raw code. Credit sell needs `crd_deal_tp` 33 (융자, with
  `crd_loan_dt`) or 99 (융자합). Modify/cancel quantity `0` = all remaining.
- **Reservations (예약주문)**: register 16:00 – 07:30 next business day (weekends/holidays allowed), sent on the order
  date; kinds 1 일반, 2 기간예약(잔량), 3 기간예약(지정수량) — period kinds are limit-only, at most 30 calendar days;
  no margin/balance checks at registration (rejections happen on submission). Credit reservations: buy 03 / 77
  (77 needs a loan date), sell 33 / 88 (loan date required). Identified later by `rgst_dt` + `rgst_seq`
  (`reserve list`). US reservations use the US `trde_tp` codes and are identified by `rsrv_dt` + `rsrv_ord_no`.
- **US order types**: buy 00/03/26/27/30/36/37; sell adds 33 MOC, 34 STOP LIMIT, 35 STOP (`stop_pric`). Modify takes
  `mdfy_uv` and/or `stop_pric`.
- **FX**: `ust31302` really converts (1: KRW→USD, 2: USD→KRW, amount in the sell currency), max 10 per account per day,
  no cancel; check `ust31301`'s applied rate first.
- **Limits**: per TR in the table (`spec show <id>`): mostly 5/s (peak 3), account/frac/reservation inquiries 1/s,
  US orders 10/s (peak 3), FX 1/s. Errors 1700 (per API), 1701 (total), 1702 (group).
- **Time**: dates `YYYYMMDD` and token expiry in KST; `todayKst()` fills date defaults.

## Excluded

- Creating/editing condition formulas — *not in the API* (영웅문4 / 영웅문Global only; the API runs saved ones by `seq`).
- Watchlist editing, app-key issuance, IP/device registration, account opening, cash deposits/withdrawals/transfers
  between accounts — *not in the API* (portal/HTS features; the watchlist TRs are read-only).
- Legacy OpenAPI+ (OCX/COM, Windows) and 영웅문 screens — *not in the API*.
- Official SDK conveniences (OS-keychain profiles, pandas, the spec/exec MCP servers, Postman collection) — *not in
  the API*; 2oolkit keeps keys in its own profiles (`2oolkit config`, `2oolkit profiles`, env vars for the default
  profile), stored in the operating system's secret store where there is one (macOS Keychain, Windows data
  protection), otherwise in the 0600 config file.
- No CLI `unregister` — a CLI stream ends by closing the socket; `KiwoomRealtime.unregister()` (REMOVE) is in the library.
- Authenticated behaviour (orders actually accepted, response shapes of private TRs, fractional/reservation
  windows) — *not verifiable* without an account: covered by doc-exact unit tests only.
- Named commands exist for 174 TRs; the remaining 180 (mostly rankings, ELW/ETF, program trading, US rankings and
  account variants) are reachable via `api <id>` / generated methods — no TR is excluded.

## Verification

- **Unit tests** (`npx vitest run src/exchanges/kiwoom`): 106 offline tests in 6 files — table integrity
  (counts, unique ids/methods, path families, exact write set, WebSocket TRs, nested fields, call limits),
  conformance of all 110 TR-bound read commands, 24 write previews and every candle interval against the guide
  (194 enumerated values checked against documented codes), builders against the guide's request examples
  (reservations, fractional, US reservations, credit, GTP), token issue/refresh/concurrency/auth-retry (incl. the
  probe-observed `code 3 + [8005:…]` and `805004 + CODE=8005` formats), continuation paging, error envelopes
  (1511, 1902, 1999, 20 query vs write, embedded 1700 retry, no retry for orders/reservations/fractional), WebSocket
  protocol, condition list-before-search, CLI flag mapping and hints.
- **LIVE** (`LIVE=1 npx vitest run src/exchanges/kiwoom`): 1 test — the table equals the guide export downloaded at
  test time (375 APIs). Kiwoom has no unauthenticated market-data endpoint, so there are no other live tests.
- **Dry-run sweep** (`SWEEP_ONLY=kiwoom LIVE=1 npx vitest run src/__tests__/dry-run-sweep.test.ts`): 27/27 write
  commands reached the preview, 0 requests sent (every Kiwoom write builds its body offline), 0 skips. Fixture
  `__tests__/dry-run.fixture.ts` supplies US tickers/exchanges, a 1,000-won-step fractional amount and a write TR for
  `api`.
- **Probes** (2026-12-05, mock host, fake token `probe-invalid-token`, no credentials, nothing that could move funds):
  1–3. `wss://mockapi.kiwoom.com:10000` `/api/websocket`, `/api/dostk/websocket`, `/api/us/websocket`: handshake OK,
     `LOGIN` → `{"trnm":"LOGIN","return_code":805004,"return_msg":"토큰 인증에 실패했습니다. 접속을 종료합니다 [CODE=8005, …]"}`;
     the server did not close the socket within 8 s.
  4. `/api/nonexistent/websocket`: no handshake (timeout, close 1006) — control.
  5. `POST https://mockapi.kiwoom.com/api/dostk/frac` `api-id: kt14641`: HTTP 200
     `{"return_code":3,"return_msg":"인증에 실패했습니다[8005:Token이 유효하지 않습니다]"}`, response headers `api-id`,
     `cont-yn: N`, `next-key:` (empty), `resp-cnt: 0`, `user-data`.
  6. Same path with `api-id: ka10001` (wrong category): same 8005 reply — the token is checked before the
     api-id/URI pairing, so paths cannot be verified without a token.
  (Probes 5–6 were repeated once; at most 8 requests in total.)
