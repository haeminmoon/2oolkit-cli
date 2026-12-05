import type { KiwoomEnv } from './types';

/** REST hosts. Mock trading (모의투자) uses its own app key and supports KRX only. */
export const KIWOOM_REST_URLS: Record<KiwoomEnv, string> = {
  real: 'https://api.kiwoom.com',
  mock: 'https://mockapi.kiwoom.com',
};

/** WebSocket hosts (realtime + condition search). */
export const KIWOOM_WS_URLS: Record<KiwoomEnv, string> = {
  real: 'wss://api.kiwoom.com:10000',
  mock: 'wss://mockapi.kiwoom.com:10000',
};

export const KIWOOM_TOKEN_PATH = '/oauth2/token';
export const KIWOOM_REVOKE_PATH = '/oauth2/revoke';
/**
 * WebSocket path for every realtime type and condition-search TR, domestic and US alike, as the guide documents
 * it (svcUri of 0B…FT, ka10171-ka10174, usa20280-usa20291; "실시간 시세 200종목 (국내·미국 합산)").
 * The older per-market paths below (Kiwoom-REST-API spec file) are still accepted by the server
 * (probe 2026-12-05) and can be selected with the `wsPath` client option.
 */
export const KIWOOM_WS_PATH = '/api/websocket';
export const KIWOOM_LEGACY_WS_PATHS = { domestic: '/api/dostk/websocket', us: '/api/us/websocket' } as const;

/** Accepted spellings of the environment setting (incl. Korean labels used in Kiwoom's portal). */
export const KIWOOM_ENV_ALIASES: Record<string, KiwoomEnv> = {
  real: 'real',
  prod: 'real',
  production: 'real',
  live: 'real',
  실전: 'real',
  실전투자: 'real',
  mock: 'mock',
  demo: 'mock',
  paper: 'mock',
  test: 'mock',
  모의: 'mock',
  모의투자: 'mock',
};

export function parseKiwoomEnv(value: string | undefined): KiwoomEnv {
  if (!value) return 'real';
  const env = KIWOOM_ENV_ALIASES[value.trim().toLowerCase()];
  if (!env) throw new Error(`Invalid Kiwoom env "${value}" (use real or mock)`);
  return env;
}

/**
 * Return codes after which a fresh token is issued and the request retried once (8005 invalid token, 8031 env
 * mismatch, 8103 token/device auth) — the official SDK's AUTH_RETRY_RETURN_CODES. Kiwoom often sends a generic
 * code with the specific one embedded: REST `{"return_code":3,"return_msg":"인증에 실패했습니다[8005:…]"}`,
 * WebSocket LOGIN `{"return_code":805004,"return_msg":"… [CODE=8005, MESSAGE=…]"}` (both seen in probes).
 */
export const AUTH_RETRY_CODES = new Set([8005, 8031, 8103]);
/** 1700 per-API, 1701 total, 1702 group request-rate limits. */
export const RATE_LIMIT_CODES = new Set([1700, 1701, 1702]);
/** `[2000] 관련자료가 없습니다` arrives as return_code 20 — an empty result, not a failure. */
export const SOFT_EMPTY_CODES = new Set([20]);

/**
 * Stock order 매매구분 (trde_tp) for kt10000/kt10001/kt10006/kt10007 — the guide's list as of 2026-12-05
 * (it dropped 62 시간외단일가 and added the GTP variants 40/46/47 since the Kiwoom-REST-API spec file).
 */
export const ORDER_TYPES: Record<string, string> = {
  '0': '보통 (limit)',
  '3': '시장가 (market)',
  '5': '조건부지정가 (conditional limit)',
  '6': '최유리지정가 (best limit)',
  '7': '최우선지정가 (priority limit)',
  '10': '보통 IOC',
  '13': '시장가 IOC',
  '16': '최유리 IOC',
  '20': '보통 FOK',
  '23': '시장가 FOK',
  '26': '최유리 FOK',
  '28': '스톱지정가 (stop limit)',
  '29': '중간가 (mid)',
  '30': '중간가 IOC',
  '31': '중간가 FOK',
  '40': '보통 GTP',
  '46': '최유리 GTP',
  '47': '최우선 GTP',
  '61': '장시작전시간외 (pre-market, prior close)',
  '81': '장마감후시간외 (post-close, closing price)',
};
/** trde_tp that need ord_uv (주문단가). */
export const PRICED_ORDER_TYPES = new Set(['0', '5', '10', '20', '28', '40']);
/** Market trde_tp: ord_uv must be empty. */
export const MARKET_ORDER_TYPES = new Set(['3', '13', '23']);

/** CLI order style → trde_tp, by time-in-force. */
export const ORDER_STYLE_CODES: Record<string, { gtc?: string; ioc?: string; fok?: string; gtp?: string }> = {
  limit: { gtc: '0', ioc: '10', fok: '20', gtp: '40' },
  market: { gtc: '3', ioc: '13', fok: '23' },
  best: { gtc: '6', ioc: '16', fok: '26', gtp: '46' },
  priority: { gtc: '7', gtp: '47' },
  mid: { gtc: '29', ioc: '30', fok: '31' },
  conditional: { gtc: '5' },
  'stop-limit': { gtc: '28' },
  'pre-market': { gtc: '61' },
  'post-close': { gtc: '81' },
};

/** 예약주문 매매구분 (kt03311/kt03312/kt03315/kt03316): 00 지정가, 03 시장가, 05 조건부지정가. */
export const RESERVE_ORDER_TYPES: Record<string, string> = { limit: '00', market: '03', conditional: '05' };
/** 예약주문구분 (rsrv_ord_tp): 1 일반, 2 기간예약(잔량), 3 기간예약(지정수량). */
export const RESERVE_KINDS: Record<string, string> = { once: '1', 'period-remaining': '2', 'period-fixed': '3' };
/** 신용/대출예약 신용구분 (crd_deal_tp): buy 03 자기융자매수 / 77 대주상환; sell 33 자기융자상환 / 88 대출매도상환. */
export const RESERVE_CREDIT_TYPES = { buy: ['03', '77'], sell: ['33', '88'] } as const;

/** 금현물 trde_tp (kt50000/kt50001). */
export const GOLD_ORDER_TYPES: Record<string, string> = { '00': '보통', '10': '보통(IOC)', '20': '보통(FOK)' };

/** 미국주식 trde_tp (ust20000 buy / ust20001 sell; the reservation TRs ust21200/ust21201 take the same codes). */
export const US_ORDER_TYPES: Record<string, { name: string; sides: Array<'buy' | 'sell'>; price: boolean; stop: boolean }> = {
  '00': { name: 'limit (지정가)', sides: ['buy', 'sell'], price: true, stop: false },
  '03': { name: 'market (시장가)', sides: ['buy', 'sell'], price: false, stop: false },
  '26': { name: 'VWAP limit', sides: ['buy', 'sell'], price: true, stop: false },
  '27': { name: 'TWAP limit', sides: ['buy', 'sell'], price: true, stop: false },
  '30': { name: 'LOC', sides: ['buy', 'sell'], price: true, stop: false },
  '33': { name: 'MOC', sides: ['sell'], price: false, stop: false },
  '34': { name: 'STOP LIMIT', sides: ['sell'], price: true, stop: true },
  '35': { name: 'STOP', sides: ['sell'], price: false, stop: true },
  '36': { name: 'VWAP market', sides: ['buy', 'sell'], price: false, stop: false },
  '37': { name: 'TWAP market', sides: ['buy', 'sell'], price: false, stop: false },
};
export const US_ORDER_STYLE_CODES: Record<string, string> = {
  limit: '00',
  market: '03',
  'vwap-limit': '26',
  'twap-limit': '27',
  loc: '30',
  moc: '33',
  'stop-limit': '34',
  stop: '35',
  vwap: '36',
  twap: '37',
};
/** US exchange codes (stex_tp). */
export const US_EXCHANGES = ['ND', 'NY', 'NA'] as const;
/** 미국주식 예약주문구분 (ust21200/ust21201 rsrv_ord_tp): same codes as the domestic reservation TRs. */
export const US_RESERVE_KINDS = RESERVE_KINDS;

/** ka10099 시장구분 (mrkt_tp). */
export const STOCK_LIST_MARKETS: Record<string, string> = {
  kospi: '0',
  kosdaq: '10',
  'k-otc': '30',
  konex: '50',
  etn: '60',
  'etn-loss-limit': '70',
  gold: '80',
  'etn-volatility': '90',
  infra: '2',
  elw: '3',
  mutual: '4',
  warrant: '5',
  reits: '6',
  'warrant-cert': '7',
  etf: '8',
  'high-yield': '9',
};

/** Ranking TRs' 시장구분: 000 전체 / 001 코스피 / 101 코스닥. */
export const RANK_MARKETS: Record<string, string> = { all: '000', kospi: '001', kosdaq: '101' };
/** Ranking/sector 거래소구분 (stex_tp): 1 KRX / 2 NXT / 3 통합. */
export const RANK_EXCHANGES: Record<string, string> = { krx: '1', nxt: '2', all: '3' };
/** Account query 거래소구분 (stex_tp, ka10075/ka10076/ka10085): 0 통합 / 1 KRX / 2 NXT. */
export const ACCOUNT_STEX: Record<string, string> = { all: '0', krx: '1', nxt: '2' };
/** Domestic order routing (dmst_stex_tp). */
export const ORDER_EXCHANGES = ['KRX', 'NXT', 'SOR'] as const;
/** Suffix appended to a 6-digit code for exchange-specific quotes (docs: KRX:039490, NXT:039490_NX, SOR:039490_AL). */
export const QUOTE_SUFFIX: Record<string, string> = { KRX: '', NXT: '_NX', SOR: '_AL' };
