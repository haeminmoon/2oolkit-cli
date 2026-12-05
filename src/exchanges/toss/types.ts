/**
 * Toss Securities Open API payload types.
 *
 * Generated from the official OpenAPI 3.1 document (v1.2.32,
 * https://openapi.tossinvest.com/openapi-docs/latest/openapi.json) and the AsyncAPI 3.0 document (v1.2.3),
 * then hand-checked. Every name carries a `Toss` prefix so the library can re-export them without clashes.
 *
 * - All numbers are decimal strings ("70000", "0.00015") — never parse them with float math for order values.
 * - Response enums are open (`TossEnum`): the docs require clients to accept unknown values.
 * - Request enums are closed unions (see constants.ts).
 */
import type {
  TossCandleInterval,
  TossCurrencyCode,
  TossIndicatorInvestorInterval,
  TossIndicatorInvestorSymbol,
  TossListingStatus,
  TossMarketCountryCode,
  TossOrderSide,
  TossOrderStatusFilter,
  TossOrderType,
  TossRankingDuration,
  TossRankingType,
  TossSectorRankingDuration,
  TossSectorRankingType,
  TossSecurityType,
  TossStockMarket,
  TossStreamType,
  TossTimeInForce,
  TossTransactionTypeCode,
} from './constants';

/** A string-literal union that still accepts values added by the server later. */
export type TossEnum<T extends string> = T | (string & Record<never, never>);

// ═══ Schemas (components.schemas) ═════════════════════════════════════════════

/** 에러 응답 envelope. 4xx/5xx 응답에 사용됩니다. 성공 응답은 별도의 `ApiResponse` 스키마를 사용합니다. */
export interface TossErrorResponse {
  error: TossApiErrorBody;
}

/** 에러 객체. 에러 식별에 필요한 최소 정보(`requestId`, `code`, `message`)와 */
export interface TossApiErrorBody {
  /** 요청을 식별하는 고유 ID. 응답 헤더 `X-Request-Id` 와 동일한 값입니다. */
  requestId: string;
  /** 에러 코드. flat string 식별자. */
  code: string;
  /** 사용자에게 노출 가능한 에러 메시지. 내부 정책상 노출이 제한되는 경우 빈 문자열로 내려갈 수 있으므로 */
  message: string;
  /** 에러 해결 힌트. 에러 코드별로 포함 여부와 키 구조가 다르며, 없는 경우 필드 자체가 생략됩니다. */
  data?: Record<string, unknown> | null;
}

/** 통화 코드. */
export type TossCurrency = TossEnum<"KRW" | "USD">;

/** 시장 국가 구분. */
export type TossMarketCountry = TossEnum<"KR" | "US">;

/** 토큰 발급 성공 응답. */
export interface TossOAuth2TokenResponse {
  /** JWT 형식의 access token. 모든 API 요청의 `Authorization: Bearer` 헤더에 담습니다. */
  access_token: string;
  /** 토큰 타입. 항상 `Bearer`. */
  token_type: TossEnum<"Bearer">;
  /** 토큰 만료까지 남은 초. */
  expires_in: number;
}

/** One RSA signing key of GET /oauth2/jwks (RFC 7517). */
export interface TossJwk {
  kty: TossEnum<'RSA'>;
  /** Key id; matches the `kid` header of an access token (JWT). */
  kid: string;
  use?: string;
  alg?: TossEnum<'RS256'>;
  /** RSA modulus (base64url). */
  n: string;
  /** RSA public exponent (base64url). */
  e: string;
}

/** GET /oauth2/jwks response (no `{ result }` envelope; Auth-group endpoints follow OAuth2 conventions). */
export interface TossJwks {
  keys: TossJwk[];
}

/** OAuth2 토큰 발급 실패 응답. */
export interface TossOAuth2ErrorResponse {
  /** 에러 코드. */
  error: TossEnum<"invalid_request" | "invalid_client" | "invalid_grant" | "unauthorized_client" | "unsupported_grant_type" | "access_denied">;
  /** 에러 상세 설명 (선택). 메시지에 non-ASCII 문자가 포함되는 경우 생략될 수 있습니다. */
  error_description?: string;
  /** 에러 정보가 게시된 페이지 URI (선택). */
  error_uri?: string;
}

export interface TossOrderbookEntry {
  /** 호가 */
  price: string;
  /** 잔량 */
  volume: string;
}

export interface TossOrderbookResponse {
  /** 데이터 시각. 데이터 미제공 시 null */
  timestamp?: string | null;
  currency: TossCurrency;
  /** 매도호가 목록 (낮은 가격순) */
  asks: TossOrderbookEntry[];
  /** 매수호가 목록 (높은 가격순) */
  bids: TossOrderbookEntry[];
}

export interface TossPriceResponse {
  /** 종목 심볼 */
  symbol: string;
  /** 데이터 시각. 체결 미발생 등으로 시각이 없을 경우 null */
  timestamp?: string | null;
  /** 현재가 */
  lastPrice: string;
  currency: TossCurrency;
}

export interface TossTrade {
  /** 체결가 */
  price: string;
  /** 체결 수량 */
  volume: string;
  /** 체결 시각 */
  timestamp: string;
  currency: TossCurrency;
}

export interface TossPriceLimitResponse {
  /** 데이터 시각 */
  timestamp: string;
  /** 상한가. 미국 주식 등 가격제한이 없는 시장에서는 null */
  upperLimitPrice?: string | null;
  /** 하한가. 미국 주식 등 가격제한이 없는 시장에서는 null */
  lowerLimitPrice?: string | null;
  currency: TossCurrency;
}

export interface TossCandlePageResponse {
  /** 캔들 목록. 최신순(`timestamp` 내림차순) 정렬 — 배열 첫 요소가 가장 최근 봉, 마지막 요소가 가장 오래된 봉입니다. */
  candles: TossCandle[];
  /** 다음 페이지 조회 시 `before` 쿼리 파라미터에 그대로 전달. 마지막 페이지면 null. */
  nextBefore?: string | null;
}

export interface TossCandle {
  /** 봉 기준 시각 */
  timestamp: string;
  /** 시가 */
  openPrice: string;
  /** 고가 */
  highPrice: string;
  /** 저가 */
  lowPrice: string;
  /** 종가 */
  closePrice: string;
  /** 거래량 */
  volume: string;
  currency: TossCurrency;
}

export interface TossStockInfo {
  /** 종목 심볼. */
  symbol: string;
  /** 종목명 (한글) */
  name: string;
  /** 영문 종목명 */
  englishName: string;
  /** 국제증권식별번호 (ISO 6166) */
  isinCode: string;
  /** 상장 시장. warnings API의 exchange(거래소 단위)와 달리 시장 세그먼트 단위로 구분 */
  market: TossEnum<"KOSPI" | "KOSDAQ" | "NYSE" | "NASDAQ" | "AMEX" | "KR_ETC" | "US_ETC">;
  /** 종목 유형 */
  securityType: TossEnum<"STOCK" | "FOREIGN_STOCK" | "DEPOSITARY_RECEIPT" | "INFRASTRUCTURE_FUND" | "REIT" | "ETF" | "FOREIGN_ETF" | "ETN" | "STOCK_WARRANTS">;
  /** 보통주 여부. 우선주인 경우 false */
  isCommonShare: boolean;
  /** 상장 상태 */
  status: TossEnum<"SCHEDULED" | "ACTIVE" | "DELISTED">;
  currency: TossCurrency;
  /** 상장일 (YYYY-MM-DD, KST 기준). 정보 미제공 시 null */
  listDate?: string | null;
  /** 상장폐지일 (YYYY-MM-DD, KST 기준). 활성 종목은 null */
  delistDate?: string | null;
  /** 발행주식수 */
  sharesOutstanding: string;
  /** 레버리지 배수. ETF/ETN에만 적용 (1.0, 2.0, -1.0 등). 일반 주식 등 해당 없는 종목은 null */
  leverageFactor?: string | null;
  /** 국내 시장 상세 정보. 국내 종목(KOSPI, KOSDAQ, KR_ETC)에만 제공되며, 해외 종목은 null */
  koreanMarketDetail?: TossKrMarketDetail | null;
}

export interface TossKrMarketDetail {
  /** 정리매매 여부 (상장폐지 절차 진행 중). */
  liquidationTrading: boolean;
  /** NXT 대체거래소 지원 여부 */
  nxtSupported: boolean;
  /** KRX 거래정지 여부 */
  krxTradingSuspended: boolean;
  /** NXT 거래정지 여부. NXT 미지원 종목(nxtSupported=false)은 null */
  nxtTradingSuspended?: boolean | null;
}

export interface TossStockWarning {
  /** 유의사항 유형. */
  warningType: TossEnum<"LIQUIDATION_TRADING" | "OVERHEATED" | "INVESTMENT_WARNING" | "INVESTMENT_RISK" | "VI_STATIC_AND_DYNAMIC" | "VI_STATIC" | "VI_DYNAMIC" | "STOCK_WARRANTS">;
  /** 거래소 코드 (KRX, NXT 등 물리적 거래소 단위). stocks API의 market(상장 시장 단위)과 추상화 수준이 다름. 거래소 무관 경고는 null */
  exchange?: string | null;
  /** 적용 시작일 (inclusive, YYYY-MM-DD, KST 기준). 시작일 미정 시 null */
  startDate?: string | null;
  /** 적용 종료일 (inclusive, YYYY-MM-DD, KST 기준). 진행 중이거나 미정 시 null */
  endDate?: string | null;
}

export interface TossListedStock {
  /** 종목 심볼. */
  symbol: string;
  /** 종목명 (한글) */
  name: string;
  /** 종목 유형 */
  securityType: TossEnum<"STOCK" | "FOREIGN_STOCK" | "DEPOSITARY_RECEIPT" | "INFRASTRUCTURE_FUND" | "REIT" | "ETF" | "FOREIGN_ETF" | "ETN" | "STOCK_WARRANTS">;
  /** 보통주 여부 */
  isCommonShare: boolean;
  /** ISIN 코드 */
  isinCode: string;
}

export interface TossStockInvestorTradingResponse {
  /** 다음 페이지 조회 기준일. 다음 페이지 조회 시 `until` 쿼리 파라미터에 그대로 전달. 더 이상 데이터가 없으면 null */
  nextUntil?: string | null;
  /** 일별 투자자 매매동향 기록 목록 (최신순). 데이터가 없으면 빈 배열 */
  records: TossStockInvestorTradingRecord[];
}

export interface TossStockInvestorTradingRecord {
  /** 매매 기준일 */
  date: string;
  /** 기록 전체의 마지막 갱신 시각 (투자자별 매매동향과 `foreignerHolding`·`cfd` 반영 포함). */
  updatedAt: string;
  /** 개인. 당일 잠정 기록에는 개인 잠정치가 제공되지 않아 null 이며, 확정치가 반영되는 당일 저녁부터 값이 채워집니다 */
  individual?: TossInvestorTradingVolume | null;
  /** 등록외국인. 미등록 외국인은 포함하지 않으며, 시장 지표의 투자자별 매매대금 */
  foreigner: TossInvestorTradingVolume;
  /** 기관 합계 */
  institution: TossStockInstitutionTradingVolume;
  /** 기타법인. 당일 잠정 기록에는 제공되지 않아 null 이며, 확정치가 반영되는 당일 저녁부터 값이 채워집니다 */
  otherCorporation?: TossInvestorTradingVolume | null;
  /** 외국인 보유 현황. 해당 일자의 보유 데이터가 아직 반영되지 않았으면 null (당일 저녁 반영, 다음 영업일 오전 확정 갱신될 수 있음) */
  foreignerHolding?: TossForeignerHolding | null;
  /** CFD(차액결제거래) 잔고 현황. 해당 일자의 잔고 데이터가 아직 반영되지 않았으면 null (다음 영업일 새벽 반영, T+1) */
  cfd?: TossCfdBalance | null;
}

export interface TossInvestorTradingVolume {
  /** 매수 거래량 (주, 정수) */
  buyVolume: string;
  /** 매도 거래량 (주, 정수) */
  sellVolume: string;
  /** 순매수 거래량 (주, 정수). 매수 거래량 − 매도 거래량, 음수면 순매도 */
  netBuyVolume: string;
}

export interface TossStockInstitutionTradingVolume {
  /** 기관 합계 매수 거래량 (주, 정수). `breakdown` 7개 항목의 `buyVolume` 합과 일치 */
  buyVolume: string;
  /** 기관 합계 매도 거래량 (주, 정수). `breakdown` 7개 항목의 `sellVolume` 합과 일치 */
  sellVolume: string;
  /** 기관 합계 순매수 거래량 (주, 정수). 매수 − 매도, 음수면 순매도. `breakdown` 7개 항목의 `netBuyVolume` 합과 일치 */
  netBuyVolume: string;
  /** 기관 세부 7개 분류별 거래량. 당일 잠정 기록에는 제공되지 않아 null 이며, 확정치가 반영되는 당일 저녁부터 값이 채워집니다 */
  breakdown?: TossStockInstitutionTradingBreakdown | null;
}

/** 기관 세부 7개 분류별 매매 거래량 */
export interface TossStockInstitutionTradingBreakdown {
  /** 금융투자 */
  financialInvestment: TossInvestorTradingVolume;
  /** 보험 */
  insurance: TossInvestorTradingVolume;
  /** 투신 */
  trust: TossInvestorTradingVolume;
  /** 사모펀드 */
  privateEquityFund: TossInvestorTradingVolume;
  /** 은행 */
  bank: TossInvestorTradingVolume;
  /** 기타금융 */
  otherFinancialInstitution: TossInvestorTradingVolume;
  /** 연기금 */
  pensionFund: TossInvestorTradingVolume;
}

export interface TossForeignerHolding {
  /** 외국인 보유 주식 수 (주, 정수) */
  holdingQuantity: string;
  /** 외국인 보유 한도 주식 수 (주, 정수) */
  limitQuantity: string;
  /** 외국인 보유 비율 (소수 비율). 상장주식수 대비 보유 주식 수. 예: `0.5089` = 50.89% */
  holdingRate: string;
}

export interface TossCfdBalance {
  /** CFD 매수 잔고 수량 (주, 정수) */
  buyBalanceQuantity: string;
  /** CFD 매수 잔고 비율 (소수 비율). 상장주식수 대비 매수 잔고 수량. 예: `0.0002` = 0.02% */
  buyBalanceRate: string;
  /** CFD 매도 잔고 수량 (주, 정수) */
  sellBalanceQuantity: string;
  /** CFD 매도 잔고 비율 (소수 비율). 상장주식수 대비 매도 잔고 수량. 예: `0.0001` = 0.01% */
  sellBalanceRate: string;
}

export interface TossProgramTradesResponse {
  /** 다음 페이지 조회 기준일. 다음 페이지 조회 시 `until` 쿼리 파라미터에 그대로 전달. 더 이상 데이터가 없으면 null */
  nextUntil?: string | null;
  /** 일별 프로그램매매 기록 목록 (최신순). 데이터가 없으면 빈 배열 */
  records: TossProgramTradeRecord[];
}

export interface TossProgramTradeRecord {
  /** 매매 기준일 */
  date: string;
  /** 차익거래 */
  arbitrage: TossProgramTradingVolume;
  /** 비차익거래 */
  nonArbitrage: TossProgramTradingVolume;
}

export interface TossProgramTradingVolume {
  /** 프로그램 매수 거래량 (주, 정수) */
  buyVolume: string;
  /** 프로그램 매도 거래량 (주, 정수) */
  sellVolume: string;
  /** 프로그램 순매수 거래량 (주, 정수). 매수 − 매도, 음수면 순매도 */
  netBuyVolume: string;
}

export interface TossShortSellingResponse {
  /** 다음 페이지 조회 기준일. 다음 페이지 조회 시 `until` 쿼리 파라미터에 그대로 전달. 더 이상 데이터가 없으면 null */
  nextUntil?: string | null;
  /** 일별 공매도 기록 목록 (최신순). 데이터가 없으면 빈 배열 */
  records: TossShortSellingRecord[];
}

export interface TossShortSellingRecord {
  /** 매매 기준일 */
  date: string;
  /** 해당 기록의 마지막 갱신 시각 */
  updatedAt: string;
  /** 공매도 거래량 (주, 정수) */
  shortSellingVolume: string;
  /** 공매도 거래대금 (KRW, 정수) */
  shortSellingAmount: string;
  /** 공매도 거래량 비중 (소수 비율, 소수 다섯째 자리까지). 해당 일자 전체 거래량 대비 공매도 거래량. */
  shortSellingVolumeRate?: string | null;
  /** 공매도 거래대금 비중 (소수 비율, 소수 넷째 자리까지). 해당 일자 전체 거래대금 대비 공매도 거래대금. */
  shortSellingAmountRate?: string | null;
}

export interface TossCreditTradesResponse {
  /** 다음 페이지 조회 기준일. 다음 페이지 조회 시 `until` 쿼리 파라미터에 그대로 전달. 더 이상 데이터가 없으면 null */
  nextUntil?: string | null;
  /** 일별 신용거래 기록 목록 (최신순). 데이터가 없으면 빈 배열 */
  records: TossCreditTradeRecord[];
}

export interface TossCreditTradeRecord {
  /** 매매 기준일 */
  date: string;
  /** 해당 기록의 마지막 갱신 시각 */
  updatedAt: string;
  /** 신용융자 (돈을 빌려 매수하는 신용거래). 해당 일자의 융자 데이터가 없으면 null */
  marginLoan?: TossCreditTradeDetail | null;
  /** 신용대주 (주식을 빌려 매도하는 개인 신용거래). 기관 간 대차거래 */
  stockLoan?: TossCreditTradeDetail | null;
}

export interface TossCreditTradeDetail {
  /** 신규 수량 (주, 정수) */
  newQuantity: string;
  /** 상환 수량 (주, 정수) */
  returnQuantity: string;
  /** 잔고 수량 (주, 정수) */
  balanceQuantity: string;
  /** 잔고 비율 (소수 비율). 상장주식수 대비 잔고 수량. 예: `0.0042` = 0.42% */
  balanceRate: string;
  /** 공여율 (소수 비율). 매매일의 종목 전체 거래량 중 해당 신용거래 유형의 거래량 비율. 예: `0.09` = 9% */
  tradingRate: string;
}

export interface TossSecuritiesLendingResponse {
  /** 다음 페이지 조회 기준일. 다음 페이지 조회 시 `until` 쿼리 파라미터에 그대로 전달. 더 이상 데이터가 없으면 null */
  nextUntil?: string | null;
  /** 일별 대차거래 기록 목록 (최신순). 데이터가 없으면 빈 배열 */
  records: TossSecuritiesLendingRecord[];
}

export interface TossSecuritiesLendingRecord {
  /** 매매 기준일 */
  date: string;
  /** 해당 기록의 마지막 갱신 시각 */
  updatedAt: string;
  /** 대차 체결 수량 (주, 정수) */
  executionQuantity: string;
  /** 대차 상환 수량 (주, 정수) */
  repaymentQuantity: string;
  /** 대차 잔고 수량 (주, 정수) */
  balanceQuantity: string;
  /** 대차 잔고 금액 (KRW, 정수) */
  balanceAmount: string;
}

export interface TossExchangeRateResponse {
  /** 기준 통화 */
  baseCurrency: TossCurrency;
  /** 표시 통화 (quote currency) */
  quoteCurrency: TossCurrency;
  /** 매수 환율 (1 baseCurrency = ? quoteCurrency) */
  rate: string;
  /** 매매기준율 (은행간 mid rate) */
  midRate: string;
  /** 매매기준율(midRate) 대비 basis points. (rate - midRate) / midRate * 10000 */
  basisPoint: string;
  /** 등락 구분 */
  rateChangeType: TossEnum<"UP" | "EQUAL" | "DOWN">;
  /** 환율 유효 시작 시각 */
  validFrom: string;
  /** 환율 유효 종료 시각 */
  validUntil: string;
}

export interface TossKrMarketCalendarResponse {
  today: TossKrMarketDay;
  previousBusinessDay: TossKrMarketDay;
  nextBusinessDay: TossKrMarketDay;
}

export interface TossKrMarketDay {
  /** 영업일 (KST 기준) */
  date: string;
  /** 거래 가능 시간 (통합 모드 (KRX+NXT) 기준). 둘 다 휴장이면 null */
  integrated?: TossIntegratedHour | null;
}

/** 거래 가능 시간. 장전/장후 시간외종가 제외, 통합 모드 (KRX+NXT) 기준. */
export interface TossIntegratedHour {
  /** 프리마켓 (NXT 접속매매). NXT 프리마켓이 휴장이면 null */
  preMarket?: TossPreMarketSession | null;
  /** 정규장. KRX·NXT 정규장의 합집합. 둘 다 휴장이면 null */
  regularMarket?: TossRegularMarketSession | null;
  /** 애프터마켓. KRX·NXT 애프터마켓의 합집합. 둘 다 휴장이면 null */
  afterMarket?: TossAfterMarketSession | null;
}

/** 프리마켓 세션 */
export interface TossPreMarketSession {
  /** 프리마켓 시작 */
  startTime: string;
  /** 프리마켓 내 시가단일가 구간 시작 (NXT 프리마켓 접속매매 종료). 단일가 정보 결손 시 null */
  singlePriceAuctionStartTime?: string | null;
  /** 프리마켓 종료 (시가단일가 종료) */
  endTime: string;
}

/** 정규장 세션. KRX·NXT 정규장의 합집합(가장 이른 시작 ~ 가장 늦은 종료). 종가단일가 구간을 포함 */
export interface TossRegularMarketSession {
  /** 정규장 시작. 가장 이른 KRX/NXT 정규장 시작 시각 */
  startTime: string;
  /** 정규장 내 종가단일가 구간 시작 (KRX 기준). KRX 휴장이면 null */
  singlePriceAuctionStartTime?: string | null;
  /** 정규장 종료 (종가단일가 종료) */
  endTime: string;
}

/** 애프터마켓 세션. KRX·NXT 애프터마켓의 합집합(가장 이른 시작 ~ 가장 늦은 종료) */
export interface TossAfterMarketSession {
  /** 애프터마켓 시작. 가장 이른 KRX/NXT 애프터마켓 시작 시각 */
  startTime: string;
  /** 애프터마켓 내 시가단일가 구간 종료 (NXT 기준). NXT 애프터마켓이 휴장이면 null */
  singlePriceAuctionEndTime?: string | null;
  /** 애프터마켓 전체 종료. 가장 늦은 KRX/NXT 애프터마켓 종료 시각 */
  endTime: string;
}

export interface TossUsMarketCalendarResponse {
  today: TossUsMarketDay;
  previousBusinessDay: TossUsMarketDay;
  nextBusinessDay: TossUsMarketDay;
}

/** 미국 시장 영업일 정보. 4 세션(`dayMarket`, `preMarket`, `regularMarket`, `afterMarket`) 각각 nullable. */
export interface TossUsMarketDay {
  /** 영업일 (미국 현지 기준) */
  date: string;
  /** 데이마켓 세션 (토스증권). 휴장이면 null */
  dayMarket?: TossUsDayMarketSession | null;
  /** 프리마켓 세션. 휴장이면 null */
  preMarket?: TossUsPreMarketSession | null;
  /** 정규장 세션. 휴장이면 null */
  regularMarket?: TossUsRegularMarketSession | null;
  /** 애프터마켓 세션. 휴장이면 null */
  afterMarket?: TossUsAfterMarketSession | null;
}

/** 데이마켓 세션 (토스증권) */
export interface TossUsDayMarketSession {
  /** 데이마켓 시작 */
  startTime: string;
  /** 데이마켓 종료 */
  endTime: string;
}

/** 프리마켓 세션 */
export interface TossUsPreMarketSession {
  /** 프리마켓 시작 */
  startTime: string;
  /** 프리마켓 종료 */
  endTime: string;
}

/** 정규장 세션 */
export interface TossUsRegularMarketSession {
  /** 정규장 시작 */
  startTime: string;
  /** 정규장 종료 */
  endTime: string;
}

/** 애프터마켓 세션 */
export interface TossUsAfterMarketSession {
  /** 애프터마켓 시작 */
  startTime: string;
  /** 애프터마켓 종료 */
  endTime: string;
}

export interface TossRankingResponse {
  /** 랭킹 집계 기준 시각. `rankings` 가 빈 배열이면 null */
  rankedAt?: string | null;
  /** 랭킹 종목 목록 (순위 오름차순). 집계 데이터가 없으면 빈 배열. 항목 수는 `count` 이하일 수 있습니다. */
  rankings: TossRankingItem[];
}

export interface TossRankingItem {
  /** 순위. 1부터 시작 */
  rank: number;
  /** 종목 심볼. KR: 6자리 종목코드 (숫자 또는 영문·숫자 조합; 예: 005930, 0101N0), US: 영문 티커 (예: AAPL) */
  symbol: string;
  currency: TossCurrency;
  price: TossRankingPrice;
  /** 거래량 (`duration` 누적). 집계 기준은 `type` 이 결정합니다 — */
  tradingVolume: string;
  /** 거래대금 (`duration` 누적). 집계 기준은 `tradingVolume` 과 동일합니다. */
  tradingAmount: string;
}

export interface TossRankingPrice {
  /** 현재가 */
  lastPrice: string;
  /** 기준가. `TOP_GAINERS` / `TOP_LOSERS` 는 `duration` 시작 시점 기준가, */
  basePrice: string;
  /** 등락률, 소수비율 (`0.0125` = 1.25%). `(lastPrice - basePrice) / basePrice`. */
  changeRate?: string | null;
}

export interface TossInvestorTradingRankingResponse {
  /** 외국인 */
  foreigner: TossInvestorNetTradingRanking;
  /** 기관 */
  institution: TossInvestorNetTradingRanking;
  /** 개인 */
  individual: TossInvestorNetTradingRanking;
}

export interface TossInvestorNetTradingRanking {
  /** 해당 투자자 랭킹의 마지막 갱신 시각입니다. 투자자마다 갱신 시점이 달라 서로 다를 수 있습니다. */
  rankedAt: string | null;
  /** 순매수 상위 종목 (`netBuyAmount` 내림차순). 항목 수는 `count` 이하일 수 있습니다. */
  netBuyRankings: TossNetBuyRankingItem[];
  /** 순매도 상위 종목 (`netSellAmount` 내림차순). 항목 수는 `count` 이하일 수 있습니다. */
  netSellRankings: TossNetSellRankingItem[];
}

export interface TossNetBuyRankingItem {
  /** 순위. 1부터 시작 */
  rank: number;
  /** 종목 심볼. 6자리 종목코드 (숫자 또는 영문·숫자 조합; 예: 005930, 0167A0) */
  symbol: string;
  currency: TossCurrency;
  /** 순매수 거래액 (매수 − 매도). 원화(KRW) 정수, 항상 양수 */
  netBuyAmount: string;
}

export interface TossNetSellRankingItem {
  /** 순위. 1부터 시작 */
  rank: number;
  /** 종목 심볼. 6자리 종목코드 (숫자 또는 영문·숫자 조합; 예: 005930, 0167A0) */
  symbol: string;
  currency: TossCurrency;
  /** 순매도 거래액 (매도 − 매수). 원화(KRW) 정수, 항상 양수 */
  netSellAmount: string;
}

export interface TossMarketIndicatorPriceResponse {
  /** 시장 지표 심볼. `GET /api/v1/market-indicators/prices` 의 심볼 카탈로그 참조 */
  symbol: string;
  /** 데이터 시각. 데이터 미제공 시 null */
  timestamp?: string | null;
  /** 현재가. 시장 호가 그대로이며, 통화·단위는 심볼 카탈로그를 따릅니다 */
  lastPrice: string;
}

export interface TossMarketIndicatorCandlePageResponse {
  /** 캔들 목록. 최신순(`timestamp` 내림차순) 정렬 — 배열 첫 요소가 가장 최근 봉, 마지막 요소가 가장 오래된 봉입니다. */
  candles: TossMarketIndicatorCandle[];
  /** 다음 페이지 조회 시 `before` 쿼리 파라미터에 그대로 전달. 마지막 페이지면 null. */
  nextBefore?: string | null;
}

export interface TossMarketIndicatorCandle {
  /** 봉 시작 시각 */
  timestamp: string;
  /** 시가 */
  openPrice: string;
  /** 고가 */
  highPrice: string;
  /** 저가 */
  lowPrice: string;
  /** 종가 */
  closePrice: string;
  /** 거래량 */
  volume: string;
}

export interface TossInvestorTradingResponse {
  /** 다음 페이지 조회 기준일. 다음 페이지 조회 시 `until` 쿼리 파라미터에 그대로 전달. 더 이상 데이터가 없으면 null */
  nextUntil?: string | null;
  /** 집계 기간별 매매대금 기록 목록 (최신순). 데이터가 없으면 빈 배열 */
  records: TossInvestorTradingRecord[];
}

export interface TossInvestorTradingRecord {
  /** 집계 기준일. `interval` 이 나타내는 집계 기간의 대표 일자 */
  date: string;
  /** 해당 기록의 마지막 갱신 시각. 당일 기록은 장 종료 전까지 갱신될 수 있으므로, */
  updatedAt: string;
  /** 개인 */
  individual: TossInvestorTradingAmount;
  /** 외국인 합계 (등록·미등록 외국인 포함) */
  foreigner: TossInvestorTradingAmount;
  /** 기관 합계. `buyAmount`/`sellAmount` 는 `breakdown` 7개 항목의 합과 일치합니다 */
  institution: TossInstitutionTradingAmount;
  /** 기타법인 */
  otherCorporation: TossInvestorTradingAmount;
}

export interface TossInvestorTradingAmount {
  /** 매수 거래대금 (KRW, 정수) */
  buyAmount: string;
  /** 매도 거래대금 (KRW, 정수) */
  sellAmount: string;
}

export interface TossInstitutionTradingAmount {
  /** 기관 합계 매수 거래대금 (KRW, 정수). `breakdown` 7개 항목의 `buyAmount` 합과 일치 */
  buyAmount: string;
  /** 기관 합계 매도 거래대금 (KRW, 정수). `breakdown` 7개 항목의 `sellAmount` 합과 일치 */
  sellAmount: string;
  breakdown: TossInstitutionTradingBreakdown;
}

/** 기관 세부 7개 분류별 매매대금 */
export interface TossInstitutionTradingBreakdown {
  /** 금융투자 */
  financialInvestment: TossInvestorTradingAmount;
  /** 보험 */
  insurance: TossInvestorTradingAmount;
  /** 투신 */
  trust: TossInvestorTradingAmount;
  /** 사모펀드 */
  privateEquityFund: TossInvestorTradingAmount;
  /** 은행 */
  bank: TossInvestorTradingAmount;
  /** 기타금융 */
  otherFinancialInstitution: TossInvestorTradingAmount;
  /** 연기금 */
  pensionFund: TossInvestorTradingAmount;
}

export interface TossSectorsResponse {
  /** 섹터 목록 (`depth` 오름차순, 같은 depth 안에서는 `sectorId` 오름차순) */
  sectors: TossSector[];
}

export interface TossSector {
  /** 섹터 식별자. 다른 섹터 API 의 경로 파라미터 `sectorId` 로 사용합니다. */
  sectorId: string;
  /** 섹터명 */
  name: string;
  /** 계층 깊이. 0 = 대분류, 1 = 중분류, 2 = 소분류 */
  depth: number;
  /** 상위 섹터의 `sectorId`. 대분류(`depth` 0)는 null */
  parentSectorId: string | null;
}

export interface TossSectorDetailResponse {
  /** 섹터 식별자 */
  sectorId: string;
  /** 섹터명 */
  name: string;
  /** 계층 깊이. 0 = 대분류, 1 = 중분류, 2 = 소분류 */
  depth: number;
  /** 상위 섹터의 `sectorId`. 대분류(`depth` 0)는 null */
  parentSectorId: string | null;
  /** 섹터 한 줄 요약. 등록되지 않은 섹터는 null */
  summary: string | null;
  performance: TossSectorPerformance;
}

/** 요청한 `marketCountry` 시장 기준 기간별 등락률 */
export interface TossSectorPerformance {
  /** 기간별 등락률. `duration` 순서(`1d` → `1y`)로 항상 6건 */
  changeRates: TossSectorChangeRate[];
}

export interface TossSectorChangeRate {
  /** 등락률 산정 기간. 모든 기간은 거래일 기준입니다. */
  duration: TossEnum<"1d" | "1w" | "1mo" | "3mo" | "6mo" | "1y">;
  /** 기간 등락률, 소수비율 (`0.0179` = 1.79%). */
  changeRate: string | null;
}

export interface TossSectorStocksResponse {
  /** 구성 주식 목록 (시가총액 내림차순). 하위 섹터의 종목을 포함합니다. 해당 시장에 구성 주식이 없으면 빈 배열. */
  stocks: TossSectorStock[];
}

export interface TossSectorStock {
  /** 종목 심볼. KR: 6자리 종목코드 (숫자 또는 영문·숫자 조합; 예: 005930, 0101N0), US: 영문 티커 (예: AAPL) */
  symbol: string;
  /** 종목명 */
  name: string;
  /** 당일 누적 거래량 (주). 시세 데이터가 없으면 null */
  volume: string | null;
  /** 당일 누적 거래대금. 통화는 `currency` 를 따르며 US 종목도 원화(KRW) 환산값입니다. 시세 데이터가 없으면 null */
  tradingAmount: string | null;
  /** 시가총액 (매일 갱신). 통화는 `currency` 를 따르며 US 종목도 원화(KRW) 환산값입니다. 데이터가 없으면 null */
  marketCapitalization: string | null;
  currency: TossCurrency;
}

export interface TossSectorEtfsResponse {
  /** 관련 ETF 목록 (직전 분기 시가총액이 큰 순서, 시가총액 정보가 없는 ETF 는 뒤). 해당 시장에 관련 ETF 가 없으면 빈 배열. */
  etfs: TossSectorEtf[];
}

export interface TossSectorEtf {
  /** ETF 심볼. KR: 6자리 종목코드 (예: 091160), US: 영문 티커 (예: SOXX) */
  symbol: string;
  /** ETF 명 */
  name: string;
}

export interface TossSectorRankingResponse {
  /** 섹터 랭킹 목록 (순위 오름차순, 최대 100건). 데이터가 없으면 빈 배열. */
  rankings: TossSectorRankingItem[];
}

export interface TossSectorRankingItem {
  /** 순위. 1부터 시작 */
  rank: number;
  /** 섹터 식별자 */
  sectorId: string;
  /** 섹터명 */
  name: string;
  /** `duration` 기간 등락률, 소수비율 (`0.0179` = 1.79%). `TOP_GAINERS` 의 랭킹 기준값입니다. */
  changeRate: string | null;
  /** `duration` 누적 거래대금. `MARKET_TRADING_AMOUNT` 의 랭킹 기준값입니다. */
  tradingAmount: string | null;
  /** 이 섹터에 속한 종목들의 시가총액 합계. 하위 섹터는 포함하지 않습니다. */
  marketCapitalization: string | null;
  currency: TossCurrency;
}

export interface TossAccount {
  /** 계좌번호 */
  accountNo: string;
  /** 계좌 식별 키. 주문 등 API 호출 시 이 값을 사용 */
  accountSeq: number;
  /** 계좌 유형. 현재는 BROKERAGE 만 지원합니다. */
  accountType: TossEnum<"BROKERAGE" | "OVERSEAS_DERIVATIVES" | "PENSION_SAVINGS" | "RESHORING_INVESTMENT">;
}

export interface TossHoldingsOverview {
  /** 투자원금. 전체 보유 종목의 통화별 합산 */
  totalPurchaseAmount: TossPriceByCurrency;
  marketValue: TossOverviewMarketValue;
  profitLoss: TossOverviewProfitLoss;
  dailyProfitLoss: TossOverviewDailyProfitLoss;
  /** 보유 종목 목록. 보유 종목이 없으면 빈 배열 */
  items: TossHoldingsItem[];
}

export interface TossHoldingsItem {
  /** 종목 심볼. KR: 6자리 종목코드 (숫자 또는 영문·숫자 조합), US: 티커 */
  symbol: string;
  /** 종목명 */
  name: string;
  marketCountry: TossMarketCountry;
  currency: TossCurrency;
  /** 보유 수량 */
  quantity: string;
  /** 현재가. 거래 통화(currency) 기준 */
  lastPrice: string;
  /** 매수 평균가. 거래 통화(currency) 기준 */
  averagePurchasePrice: string;
  marketValue: TossMarketValue;
  profitLoss: TossProfitLoss;
  dailyProfitLoss: TossDailyProfitLoss;
  cost: TossCost;
}

/** 통화별 합산 금액. 각 통화 필드는 해당 통화로 거래된 종목의 합만 포함합니다 (환율 환산을 통한 통화 간 합산 미포함). */
export interface TossPriceByCurrency {
  /** KRW로 거래되는 국내 종목의 합산 금액. 국내 종목이 없으면 0 */
  krw: string;
  /** USD로 거래되는 해외 종목의 합산 금액. 해외 종목이 없으면 null */
  usd?: string | null;
}

/** 시장 평가금액. 전체 보유 종목의 통화별 합산 */
export interface TossOverviewMarketValue {
  /** 시장 평가금액 */
  amount: TossPriceByCurrency;
  /** 세금/수수료 공제 후 평가금액 */
  amountAfterCost: TossPriceByCurrency;
}

/** 손익. 전체 보유 종목의 통화별 합산 */
export interface TossOverviewProfitLoss {
  /** 손익금액 */
  amount: TossPriceByCurrency;
  /** 세금/수수료 공제 후 손익금액 */
  amountAfterCost: TossPriceByCurrency;
  /** 손익률 (소수비율). 전체 자산을 현재 환율로 원화 환산한 기준. 0.1516 = 15.16% */
  rate: string;
  /** 세금/수수료 공제 후 손익률 (소수비율). 전체 자산을 현재 환율로 원화 환산한 기준. 0.1406 = 14.06% */
  rateAfterCost: string;
}

/** 일간 손익. 전체 보유 종목의 통화별 합산 */
export interface TossOverviewDailyProfitLoss {
  /** 일간 손익금액 */
  amount: TossPriceByCurrency;
  /** 일간 손익률 (소수비율). 전체 자산을 현재 환율로 원화 환산한 기준. 0.0185 = 1.85% */
  rate: string;
}

/** 시장 평가. 거래 통화(currency) 기준 */
export interface TossMarketValue {
  /** 매입금액 */
  purchaseAmount: string;
  /** 시장 평가금액 */
  amount: string;
  /** 세금/수수료 공제 후 평가금액 */
  amountAfterCost: string;
}

/** 손익. 거래 통화(currency) 기준 */
export interface TossProfitLoss {
  /** 손익금액 */
  amount: string;
  /** 세금/수수료 공제 후 손익금액 */
  amountAfterCost: string;
  /** 손익률. 소수비율 (0.1077 = 10.77%) */
  rate: string;
  /** 세금/수수료 공제 후 손익률. 소수비율 (0.0846 = 8.46%) */
  rateAfterCost: string;
}

/** 일간 손익. 거래 통화(currency) 기준 */
export interface TossDailyProfitLoss {
  /** 일간 손익금액 */
  amount: string;
  /** 일간 손익률. 소수비율 (0.0141 = 1.41%) */
  rate: string;
}

/** 비용. 거래 통화(currency) 기준 */
export interface TossCost {
  /** 수수료 */
  commission: string;
  /** 세금. 세금이 없는 경우 null */
  tax?: string | null;
}

export interface TossOrderModifyRequest {
  /** 변경할 호가 유형. */
  orderType: "LIMIT" | "MARKET";
  /** 변경할 수량. */
  quantity?: string;
  /** 변경할 가격. `orderType`이 `LIMIT` 일 때만 사용합니다. */
  price?: string;
  /** 착오주문 방지를 위한 주문 확인 플래그. 기본값 `false`. */
  confirmHighValueOrder?: boolean;
}

export interface TossOrderResponse {
  /** 서버 생성 주문 식별자. 정정/취소 시 사용 */
  orderId: string;
  /** 요청 시 전달한 값 그대로 반환. 미전달 시 `null`. */
  clientOrderId?: string | null;
}

export interface TossOrderOperationResponse {
  /** 정정/취소로 새로 발급된 주문 식별자. 원주문의 orderId 와 다릅니다. */
  orderId: string;
}

/** 조건주문 생성 요청. "이 가격(triggerPrice)에 닿으면 매수/매도(orderSide) 주문" 만 입력하면 됩니다. */
export interface TossConditionalOrderCreateRequest {
  /** 종목 심볼. KRX: 6자리 종목코드 (숫자 또는 영문·숫자 조합), US: 영문 티커 */
  symbol: string;
  /** 조건주문 타입 (조건의 개수와 관계). */
  type: "SINGLE" | "OCO" | "OTO";
  /** 매매 수량 (주 단위). 조건주문 그룹 공통값 — OCO/OTO 는 동일 포지션이라 first/second 가 같은 수량을 씁니다. */
  quantity: string;
  /** 호가유형 (그룹 공통). `LIMIT`(지정가) 이면 각 조건의 `orderPrice` 가 필수이고, `MARKET`(시장가) 이면 `orderPrice` 를 지정할 수 없습니다. */
  orderType: "LIMIT" | "MARKET";
  /** 멱등키 (선택) — 주문 생성 API 와 동일. 동일한 값으로 재요청 시 중복 생성을 방지합니다. */
  clientOrderId?: string;
  /** 조건주문 만료일 (YYYY-MM-DD, 필수). 오늘로부터 최대 1년까지 지정할 수 있습니다. 만료일까지 조건이 충족되지 않으면 자동 만료됩니다. */
  expireDate: string;
  /** 첫번째 감시 조건 (필수). OTO 는 먼저 감시할 부모 조건입니다. */
  first: TossConditionRequest;
  /** 두번째 감시 조건. SINGLE 은 생략(설정하지 않음), OCO/OTO 는 필수. 그 외 구조·규칙은 first 와 동일합니다. */
  second?: TossConditionRequest | null;
  /** 1억원 이상 주문 동의 여부 */
  confirmHighValueOrder?: boolean;
}

/** 조건주문 수정 요청. 등록과 동일하게 "이 가격에 닿으면 매매" 만 입력하며, */
export interface TossConditionalOrderModifyRequest {
  /** 변경 결과 타입. 수정 시 타입 전환(예: SINGLE→OCO)이 허용됩니다. */
  type: "SINGLE" | "OCO" | "OTO";
  /** 매매 수량 (주 단위, 그룹 공통). */
  quantity: string;
  /** 호가유형 (그룹 공통). LIMIT(지정가)/MARKET(시장가). OCO/OTO 는 지정가만 지원합니다. */
  orderType: "LIMIT" | "MARKET";
  /** 조건주문 만료일 (수정 시 필수). 오늘로부터 최대 1년까지 지정할 수 있습니다. */
  expireDate: string;
  /** 첫번째 감시 조건 (필수). OTO 는 먼저 감시할 부모 조건입니다. */
  first: TossConditionRequest;
  /** 두번째 감시 조건. SINGLE 은 생략(설정하지 않음), OCO/OTO 는 필수. 그 외 구조·규칙은 first 와 동일합니다. */
  second?: TossConditionRequest | null;
  /** 1억원 이상 주문 동의 여부 */
  confirmHighValueOrder?: boolean;
}

/** 감시 조건 (leg). 가격이 `triggerPrice` 에 닿으면 `orderSide`(매수/매도) 주문을 냅니다. */
export interface TossConditionRequest {
  /** 매매 유형 (매수/매도) */
  orderSide: "BUY" | "SELL";
  /** 감시 가격. 현재가가 이 값에 닿으면 주문을 생성합니다. */
  triggerPrice: string;
  /** [orderType=LIMIT] 주문 가격(지정가). 트리거 시 이 가격의 지정가 주문을 생성합니다. MARKET 이면 보내지 않습니다. */
  orderPrice?: string;
}

/** 조건주문 수정·취소 응답. 대상 조건주문 식별자만 반환합니다. */
export interface TossConditionalOrderResponse {
  /** 조건주문 식별자 */
  conditionalOrderId: string;
}

export interface TossPaginatedConditionalOrderResponse {
  conditionalOrders: TossConditionalOrderDetailResponse[];
  /** 다음 페이지 커서. 마지막 페이지면 null. */
  nextCursor?: string | null;
  /** 다음 페이지 존재 여부 */
  hasNext: boolean;
}

/** 조건주문 조회 응답 (목록 항목 / 상세 공용). 모든 타입을 단일 스키마로 표현하며, */
export interface TossConditionalOrderDetailResponse {
  /** 조건주문 식별자. 상세 조회·수정·취소에 사용합니다. */
  conditionalOrderId: string;
  /** 조건주문 타입. */
  type: TossEnum<"SINGLE" | "OCO" | "OTO">;
  /** 조건주문(그룹) 상태 — 살아있는 조건(leg)의 상태를 대표로 따릅니다. */
  status: TossEnum<"WATCHING" | "PAUSED" | "ORDERING" | "ORDERED" | "COMPLETED" | "EXPIRED">;
  /** 종목 심볼. KRX: 6자리 종목코드 (숫자 또는 영문·숫자 조합), US: 영문 티커 */
  symbol: string;
  /** 시장 구분 */
  market: TossEnum<"KR" | "US">;
  /** 매매 수량 (주 단위, 그룹 공통). */
  quantity: string;
  /** 호가유형 (그룹 공통). LIMIT(지정가)/MARKET(시장가). */
  orderType: TossEnum<"LIMIT" | "MARKET">;
  /** 조건주문 만료일 (조건주문 1건의 모든 감시 조건이 공유). 이 날짜까지 미충족 시 자동 만료됩니다. */
  expireDate?: string;
  /** 첫번째 감시 조건 (OTO 는 부모) */
  first: TossConditionalOrderCondition;
  /** 두번째 감시 조건. OCO/OTO 만 존재하며 단일(SINGLE)은 null. */
  second?: TossConditionalOrderCondition | null;
  /** 조건주문 등록 시각 (KST) */
  createdAt: string;
}

export interface TossConditionalOrderCondition {
  /** 감시 조건 세부 타입 (그룹 타입을 구성하는 단위). */
  type: TossEnum<"STOP" | "PROFIT_RATE">;
  /** 조건(leg) 단위 상태. 최상위 조건주문 `status` 와 달리 leg 전용인 `HOLDING`·`CANCELED` 를 포함합니다. */
  status: TossEnum<"WATCHING" | "HOLDING" | "PAUSED" | "ORDERING" | "ORDERED" | "COMPLETED" | "EXPIRED" | "CANCELED">;
  /** 매매 유형 (매수/매도). 조건 충족 시 이 유형으로 주문을 냅니다. 등록 요청의 `orderSide` 와 같은 값입니다. */
  orderSide: TossEnum<"BUY" | "SELL">;
  /** 이 가격에 닿으면 트리거됩니다. */
  triggerPrice?: string | null;
  /** [PROFIT_RATE 전용] 감시 수익률. **퍼센트(%) 단위**입니다 (예: `10.5` = +10.5%). */
  targetProfitRate?: string | null;
  /** 주문 가격(지정가). 그룹 호가유형(orderType)이 LIMIT 이면 값이 있고, MARKET 이면 null. */
  orderPrice?: string | null;
  /** 조건 충족으로 생성된 주문의 ID. 일반 주문 API(`GET /orders/{orderId}` 등)에 그대로 사용할 수 있습니다. 주문 생성 전이면 null. */
  triggeredOrderId?: string | null;
}

/** 주문 목록 페이징 응답. */
export interface TossPaginatedOrderResponse {
  /** 주문 목록 */
  orders: TossOrder[];
  /** 다음 페이지 커서. 다음 페이지가 없으면 null */
  nextCursor: string | null;
  /** 다음 페이지 존재 여부 */
  hasNext: boolean;
}

export interface TossOrder {
  /** 주문 식별자 */
  orderId: string;
  /** 종목 심볼. KRX: 6자리 종목코드 (숫자 또는 영문·숫자 조합), US: 영문 티커 */
  symbol: string;
  /** 주문 방향 */
  side: TossEnum<"BUY" | "SELL">;
  /** 호가 유형. */
  orderType: TossEnum<"LIMIT" | "MARKET">;
  /** 주문 유효 조건 (Time In Force). `orderType` 과 결합되어 주문 방식이 결정됩니다 (예: `LIMIT` + `CLS` = LOC). */
  timeInForce: TossEnum<"DAY" | "CLS" | "OPG">;
  status: TossOrderStatus;
  /** 주문 가격 (native currency). MARKET 주문 시 null */
  price?: string | null;
  /** 주문 수량 */
  quantity: string;
  /** 주문 금액 (USD). 금액 기반 US 시장가 매수 주문에만 해당. 그 외 null */
  orderAmount?: string | null;
  currency: TossCurrency;
  /** 주문 시간 (ISO 8601, KST) */
  orderedAt: string;
  /** 취소 시간 (ISO 8601, KST). 해당 없으면 null */
  canceledAt?: string | null;
  /** 체결 결과. 체결 내역이 없으면 filledQuantity=0 */
  execution: TossOrderExecution;
}

export interface TossOrderExecution {
  /** 체결 수량 */
  filledQuantity: string;
  /** 평균 체결 가격 (native currency). 부분 체결 시 체결된 건의 평균, 미체결 시 null */
  averageFilledPrice: string | null;
  /** 총 체결 금액 (native currency) */
  filledAmount: string | null;
  /** 총 체결 수수료 (native currency) */
  commission: string | null;
  /** 총 체결 세금 (native currency) */
  tax: string | null;
  /** 최종 체결 시간 (ISO 8601, KST) */
  filledAt: string | null;
  /** 결제 예정일 (YYYY-MM-DD, KST 기준). 미결제 시 null */
  settlementDate: string | null;
}

/** 주문 상태. */
export type TossOrderStatus = TossEnum<"PENDING" | "PENDING_CANCEL" | "PENDING_REPLACE" | "PARTIAL_FILLED" | "FILLED" | "CANCELED" | "REJECTED" | "CANCEL_REJECTED" | "REPLACE_REJECTED" | "REPLACED">;

export interface TossBuyingPowerResponse {
  currency: TossCurrency;
  /** 현금 기반 매수 가능 금액 (미수 미발생 기준). */
  cashBuyingPower: string;
}

export interface TossSellableQuantityResponse {
  /** 판매 가능 수량. */
  sellableQuantity: string;
}

export interface TossCommission {
  marketCountry: TossMarketCountry;
  /** 매매 수수료율 (소수 비율). 예: `0.00015` = 0.015% */
  commissionRate: string;
  /** 수수료 적용 시작일 (YYYY-MM-DD, KST 기준). 해외주식은 null */
  startDate?: string | null;
  /** 수수료 적용 종료일 (YYYY-MM-DD, KST 기준). 무기한 적용 시 null */
  endDate?: string | null;
}

/** 거래내역 페이징 응답. */
export interface TossPaginatedTransactionResponse {
  /** 거래 목록. 조건에 맞는 미결제 내역을 먼저 반환하며, 각 그룹 안에서는 정렬 기준 시각의 최신순입니다. */
  transactions: TossTransaction[];
  /** 다음 페이지 커서. 다음 페이지가 없으면 null입니다. 값의 길이와 내부 구조에 의존하지 말고 그대로 전달하세요. 문서 예시의 커서는 실제 요청에 사용할 수 없는 가상 값입니다. */
  nextCursor: string | null;
  /** 다음 페이지 존재 여부 */
  hasNext: boolean;
}

/** 모든 금액(`filledPrice`·`amount`·`commission`·`tax`·`netAmount`)은 `currency` 통화이며 부호(+/−)가 없습니다. */
export interface TossTransaction {
  transactionType: TossTransactionType;
  /** 거래가 속한 시장. */
  marketCountry: TossMarketCountry;
  /** 이 거래의 모든 금액이 표시된 통화. `KR` 거래는 `KRW`, `US` 거래는 `USD` */
  currency: TossCurrency;
  /** 종목 심볼. 주식·옵션 거래에 제공하며, 주식 심볼을 확인할 수 없으면 null입니다. */
  symbol: string | null;
  /** 거래 상품을 구분하는 값입니다. 종목과 관련된 거래(매매·입출고·배당, 채권 이자·만기·이자 세금)면 유형과 무관하게 채우고, */
  assetClass: TossAssetClass | null;
  /** 국제증권식별번호 (ISO 6166). 주식·채권 거래에 채웁니다. 옵션은 ISIN 이 없고 현금 거래는 종목이 없어 null 입니다. */
  isinCode: string | null;
  /** 수량. `BUY`·`SELL`·`SECURITIES_TRANSFER_IN`·`SECURITIES_TRANSFER_OUT` 에 제공하며 그 외는 null 입니다. */
  quantity: string | null;
  /** 매매 단가. `BUY`·`SELL`에 제공하며 그 외는 null입니다. */
  filledPrice: string | null;
  /** `currency` 통화 기준 거래금액. 합산 내역은 거래금액의 합계를 제공하며, 단가가 null일 수 있으므로 단가와 수량으로 재계산하지 않습니다. */
  amount: string | null;
  /** 수수료. 입출고·환전을 포함한 모든 유형에서 해당 거래의 금액을 제공하며, 값이 없으면 `"0"`입니다. */
  commission: string;
  /** 해당 거래에 기록된 세금 합계. 값이 없으면 `"0"`입니다. 미국 채권 이자 입금의 세금은 `"0"`이며, 별도로 출금되는 원화 세금은 `WITHDRAWAL` 거래로 제공합니다. 이 경우 `amount`와 `tax`에 같은 세액이 표시될 수 있으며, `amount`에서 `tax`를 다시 차감하지 않습니다. */
  tax: string;
  /** 수수료와 세금을 반영한 정산 금액입니다. 결제 완료 내역은 정산된 금액이며, 미결제 내역은 결제 전에 계산된 금액입니다. */
  netAmount: string | null;
  /** 해당 거래의 환율 (1 USD당 KRW). `currency`가 `USD`인 결제 완료 거래에 제공하며, 값이 없으면 null입니다. 증권 입출고는 null입니다. */
  exchangeRate: string | null;
  /** KST 기준 결제일 (YYYY-MM-DD). 모든 거래에 제공합니다. */
  settlementDate: string;
  /** 결제 완료 여부. 미결제는 false이며, 예상 결제일이 오늘 또는 과거여도 미결제일 수 있습니다. */
  settled: boolean;
  /** 결제 완료 내역의 거래 처리일시(KST, +09:00). 매매는 결제 처리시각이며 주문시각이나 체결시각이 아닙니다. */
  transactionTime: string | null;
  /** 국내 거래의 취소 여부. true이면 거래를 취소한 내역이며, 원거래는 목록에서 제외됩니다. */
  isCancellation: boolean;
}

/** 거래 유형. 요청 `transactionTypes` 와 같은 값 체계입니다. */
export type TossTransactionType = TossEnum<"BUY" | "SELL" | "SECURITIES_TRANSFER_IN" | "SECURITIES_TRANSFER_OUT" | "DEPOSIT" | "WITHDRAWAL" | "EXCHANGE_IN" | "EXCHANGE_OUT" | "DIVIDEND" | "INTEREST" | "FEE">;

/** 거래 상품군. */
export type TossAssetClass = TossEnum<"STOCK" | "BOND" | "OPTION">;

/** 조건주문 생성 응답. */
export interface TossConditionalOrderCreateResponse {
  /** 서버가 생성한 조건주문 식별자. 이후 조회·수정·취소에 사용합니다. */
  conditionalOrderId: string;
  /** 요청에 사용한 멱등키(`clientOrderId`)를 그대로 반환합니다. 요청에 없었으면 null. */
  clientOrderId?: string | null;
}


// ═══ Order create request (oneOf in the spec) ═════════════════════════════════

interface TossOrderCreateBase {
  /** Idempotency key (≤36 chars, [a-zA-Z0-9-_]); a retry with the same key within 10 minutes returns the first result. */
  clientOrderId?: string;
  /** KRX 6-char code or US ticker. */
  symbol: string;
  side: TossOrderSide;
  /** Must be true for orders ≥ 100,000,000 KRW (`400 confirm-high-value-required`). */
  confirmHighValueOrder?: boolean;
}

/**
 * Quantity-based order (KR + US). `quantity` is a positive integer, except US MARKET SELL which accepts up to
 * 6 decimals (regular session until 1h before the close). LIMIT requires `price`; MARKET forbids it.
 * `timeInForce`: DAY (default), CLS (US LIMIT only), OPG (KR only).
 */
export interface TossOrderCreateQuantityBased extends TossOrderCreateBase {
  orderType: TossOrderType;
  timeInForce?: TossTimeInForce;
  quantity: string;
  /** KR: integer KRW on the tick grid. US: ≥$1 → 2 decimals, <$1 → 4 decimals (extra digits are truncated). */
  price?: string;
}

/** Amount-based order (US MARKET only, regular session until 1h before the close). */
export interface TossOrderCreateAmountBased extends TossOrderCreateBase {
  orderType: 'MARKET';
  /** USD amount to trade; the filled quantity follows the market price. */
  orderAmount: string;
}

export type TossOrderCreateRequest = TossOrderCreateQuantityBased | TossOrderCreateAmountBased;

// ═══ Client method parameters (camelCase = native names) ══════════════════════

/** Every account/asset/order call accepts an `accountSeq` override (else the client default / auto-resolved). */
export interface TossAccountOption {
  accountSeq?: number | string;
}

export interface TossTradesParams {
  symbol: string;
  /** 1–50 (default 50). */
  count?: number;
}

export interface TossCandlesParams {
  symbol: string;
  interval: TossCandleInterval;
  /** 1–200 (default 100). */
  count?: number;
  /** Inclusive upper bound (ISO 8601 with offset); pass the previous page's `nextBefore`. */
  before?: string;
  /** Adjusted prices (server default true). */
  adjusted?: boolean;
}

export interface TossCandlesPagedParams extends Omit<TossCandlesParams, 'count'> {
  /** Total candles wanted (walks `nextBefore` in pages of 200). */
  total: number;
  /** Pause between pages in ms (default 100; MARKET_DATA_CHART allows 20 req/s). */
  delayMs?: number;
}

export interface TossListStocksParams {
  market: TossStockMarket;
  /** Default ACTIVE. */
  status?: TossListingStatus;
  securityType?: TossSecurityType;
  /** true = common shares only, false = preferred only. */
  commonShare?: boolean;
}

/** KR-only daily trend series (`/stocks/{symbol}/investor-trading|program-trades|short-selling|credit-trades|securities-lending`). */
export interface TossTrendParams {
  symbol: string;
  /** 1–100 (default 10). */
  count?: number;
  /** Inclusive `YYYY-MM-DD`; pass the previous page's `nextUntil`. */
  until?: string;
}

export interface TossExchangeRateParams {
  baseCurrency: TossCurrencyCode;
  quoteCurrency: TossCurrencyCode;
  /** Rate at a past instant (ISO 8601). */
  dateTime?: string;
}

export interface TossRankingsParams {
  type: TossRankingType;
  marketCountry: TossMarketCountryCode;
  /** TOP_GAINERS / TOP_LOSERS do not support `realtime`. */
  duration: TossRankingDuration;
  excludeInvestmentCaution?: boolean;
  /** 1–100 (default 100). */
  count?: number;
}

export interface TossIndicatorCandlesParams {
  symbol: string;
  /** `1m` for KOSPI/KOSDAQ only; bonds support `1d` only. */
  interval: TossCandleInterval;
  count?: number;
  before?: string;
}

export interface TossIndicatorInvestorTradingParams {
  symbol: TossIndicatorInvestorSymbol;
  interval: TossIndicatorInvestorInterval;
  count?: number;
  until?: string;
}

export interface TossSectorParams {
  sectorId: string;
  marketCountry: TossMarketCountryCode;
}

export interface TossSectorRankingsParams {
  type: TossSectorRankingType;
  marketCountry: TossMarketCountryCode;
  duration: TossSectorRankingDuration;
}

export interface TossHoldingsParams extends TossAccountOption {
  symbol?: string;
}

export interface TossTransactionsParams extends TossAccountOption {
  /** OR filter; omitted/empty = all types. */
  transactionTypes?: TossTransactionTypeCode[];
  /** Settlement date from (inclusive, KST `YYYY-MM-DD`). */
  from?: string;
  /** Settlement date to (inclusive, KST `YYYY-MM-DD`); omit to include unsettled rows. */
  to?: string;
  cursor?: string;
  /** 1–100 (default 20). */
  limit?: number;
}

export interface TossOrdersParams extends TossAccountOption {
  /** OPEN returns every working order (limit/cursor ignored); CLOSED is paginated. */
  status: TossOrderStatusFilter;
  symbol?: string;
  /** orderedAt from (inclusive, KST `YYYY-MM-DD`). */
  from?: string;
  to?: string;
  cursor?: string;
  /** CLOSED only: 1–100 (default 20). */
  limit?: number;
}

export interface TossConditionalOrdersParams extends TossAccountOption {
  status: TossOrderStatusFilter;
  symbol?: string;
  cursor?: string;
  limit?: number;
}

export interface TossBuyingPowerParams extends TossAccountOption {
  currency: TossCurrencyCode;
}

export interface TossSellableQuantityParams extends TossAccountOption {
  symbol: string;
}

// ═══ WebSocket (AsyncAPI) ═════════════════════════════════════════════════════

/** One subscription entry. `codes` are symbols, or the accountSeq (as a string) for `personal:*`. */
export interface TossStreamSubscription {
  type: TossStreamType;
  codes: string[];
}

/** A declaration is ONE array = the whole current subscription set (full replace; `[]` unsubscribes all). */
export type TossStreamDeclaration = Array<{ id: string } | TossStreamSubscription>;

export interface TossStreamAck {
  type: 'subscriptions';
  /** Echoed when the declaration carried an `{ id }` element. */
  id?: string;
  /** Full topic keys, e.g. `trade:us:AAPL`. */
  subscribed: string[];
  rejected: Array<{ target: string; code: string; message: string }>;
}

export interface TossStreamErrorFrame {
  type: 'error';
  /** wrong-format · no-type · invalid-type · no-codes · too-many-topics · too-many · rate-limit-exceeded ·
   *  internal-error · auth-revoked (connection closes) · server-shutdown (connection closes). */
  error: { code: string; message: string };
  id?: string;
}

export interface TossStreamPong {
  type: 'pong';
}

export interface TossStreamTrade {
  price: string;
  volume: string;
  timestamp: string;
  currency: TossCurrency;
}

/** Full snapshot every frame (same shape as GET /api/v1/orderbook). */
export type TossStreamOrderbook = TossOrderbookResponse;

export interface TossStreamOrderEvent {
  event: TossEnum<
    | 'PENDING'
    | 'PARTIAL_FILL'
    | 'FILL'
    | 'CANCELING'
    | 'CANCELED'
    | 'REPLACING'
    | 'REPLACED'
    | 'REJECTED'
    | 'CANCEL_REJECTED'
    | 'REPLACE_REJECTED'
  >;
  accountSeq: string;
  /** Same shape as GET /api/v1/orders/{orderId} minus `execution.filledAt`. */
  order: Omit<TossOrder, 'execution'> & { execution: Omit<TossOrderExecution, 'filledAt'> };
}

export interface TossStreamConditionalOrderEvent {
  event: TossEnum<'WATCHING' | 'ORDERING' | 'ORDERED' | 'COMPLETED' | 'PAUSED' | 'EXPIRED' | 'CANCELED' | 'MODIFIED'>;
  accountSeq: string;
  /** Same shape as GET /api/v1/conditional-orders/{id}; top-level status may also be CANCELED here. */
  conditionalOrder: TossConditionalOrderDetailResponse;
}

export interface TossStreamMessage<T = unknown> {
  type: 'message';
  /** `<type>:<code>`, e.g. `trade:kr:005930`, `personal:order:3`. */
  topic: string;
  data: T;
}

export type TossStreamFrame = TossStreamAck | TossStreamErrorFrame | TossStreamPong | TossStreamMessage;
