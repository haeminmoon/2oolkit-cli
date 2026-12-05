/**
 * Binance endpoints and enums, from the official docs (checked 2026-12-04):
 *   Spot      https://developers.binance.com/docs/binance-spot-api-docs  (github.com/binance/binance-spot-api-docs)
 *   USDⓈ-M    https://developers.binance.com/docs/derivatives/usds-margined-futures
 *   COIN-M    https://developers.binance.com/docs/derivatives/coin-margined-futures
 *   Wallet    https://developers.binance.com/docs/wallet
 *   Sub-acct  https://developers.binance.com/docs/sub_account
 */

/**
 * `prod` — live. `testnet` — Spot Testnet (testnet.binance.vision) / Futures testnet (demo-fapi, demo-dapi).
 * `demo` — Spot Demo Mode (demo-api.binance.com); futures use the same demo hosts as `testnet`.
 */
export type BinanceEnv = 'prod' | 'testnet' | 'demo';
export const BINANCE_ENVS: readonly BinanceEnv[] = ['prod', 'testnet', 'demo'];

export interface BinanceHosts {
  /** Spot REST (also /sapi wallet + sub-account on prod). */
  spotRest: string;
  /** Spot WebSocket API (used for the spot user data stream). */
  spotWsApi: string;
  /** Spot market streams root (append `/ws/<stream>` or `/stream?streams=`). */
  spotStream: string;
  /** USDⓈ-M REST. */
  umRest: string;
  /** USDⓈ-M stream root; routed paths `/public`, `/market`, `/private` are appended. */
  umStream: string;
  /** COIN-M REST. */
  cmRest: string;
  /** COIN-M stream root. */
  cmStream: string;
  /** USDⓈ-M WebSocket API. */
  umWsApi: string;
  /** COIN-M WebSocket API. */
  cmWsApi: string;
  /** /sapi endpoints exist only on prod. */
  sapi: boolean;
}

export const BINANCE_HOSTS: Record<BinanceEnv, BinanceHosts> = {
  prod: {
    spotRest: 'https://api.binance.com',
    spotWsApi: 'wss://ws-api.binance.com:443/ws-api/v3',
    spotStream: 'wss://stream.binance.com:9443',
    umRest: 'https://fapi.binance.com',
    umStream: 'wss://fstream.binance.com',
    cmRest: 'https://dapi.binance.com',
    cmStream: 'wss://dstream.binance.com',
    umWsApi: 'wss://ws-fapi.binance.com/ws-fapi/v1',
    cmWsApi: 'wss://ws-dapi.binance.com/ws-dapi/v1',
    sapi: true,
  },
  testnet: {
    spotRest: 'https://testnet.binance.vision',
    spotWsApi: 'wss://ws-api.testnet.binance.vision/ws-api/v3',
    spotStream: 'wss://stream.testnet.binance.vision',
    umRest: 'https://demo-fapi.binance.com',
    umStream: 'wss://demo-fstream.binance.com',
    cmRest: 'https://demo-dapi.binance.com',
    cmStream: 'wss://demo-dstream.binance.com',
    // The futures WebSocket API docs list only this testnet host (no demo-* variant).
    umWsApi: 'wss://testnet.binancefuture.com/ws-fapi/v1',
    cmWsApi: 'wss://testnet.binancefuture.com/ws-dapi/v1',
    sapi: false,
  },
  demo: {
    spotRest: 'https://demo-api.binance.com',
    spotWsApi: 'wss://demo-ws-api.binance.com/ws-api/v3',
    spotStream: 'wss://demo-stream.binance.com',
    umRest: 'https://demo-fapi.binance.com',
    umStream: 'wss://demo-fstream.binance.com',
    cmRest: 'https://demo-dapi.binance.com',
    cmStream: 'wss://demo-dstream.binance.com',
    // The futures WebSocket API docs list only this testnet host (no demo-* variant).
    umWsApi: 'wss://testnet.binancefuture.com/ws-fapi/v1',
    cmWsApi: 'wss://testnet.binancefuture.com/ws-dapi/v1',
    sapi: false,
  },
};

export function binanceHosts(env: BinanceEnv = 'prod'): BinanceHosts {
  const hosts = BINANCE_HOSTS[env];
  if (!hosts) throw new Error(`binance: unknown env "${env}" (expected ${BINANCE_ENVS.join(' | ')})`);
  return hosts;
}

// ─── Enums (native values) ────────────────────────────────────────────────────

export const SIDES = ['BUY', 'SELL'] as const;
export type BinanceSide = (typeof SIDES)[number];

export const SPOT_ORDER_TYPES = ['LIMIT', 'MARKET', 'STOP_LOSS', 'STOP_LOSS_LIMIT', 'TAKE_PROFIT', 'TAKE_PROFIT_LIMIT', 'LIMIT_MAKER'] as const;
export type SpotOrderType = (typeof SPOT_ORDER_TYPES)[number];
export const SPOT_TIF = ['GTC', 'IOC', 'FOK'] as const;
export const SPOT_RESP_TYPES = ['ACK', 'RESULT', 'FULL'] as const;
export const SPOT_STP_MODES = ['NONE', 'EXPIRE_MAKER', 'EXPIRE_TAKER', 'EXPIRE_BOTH', 'DECREMENT', 'TRANSFER'] as const;
export const SPOT_PEG_PRICE_TYPES = ['PRIMARY_PEG', 'MARKET_PEG'] as const;
export const SPOT_PEG_OFFSET_TYPES = ['PRICE_LEVEL'] as const;
export const SPOT_CANCEL_RESTRICTIONS = ['ONLY_NEW', 'ONLY_PARTIALLY_FILLED'] as const;
export const SPOT_CANCEL_REPLACE_MODES = ['STOP_ON_FAILURE', 'ALLOW_FAILURE'] as const;
export const SPOT_RATE_LIMIT_EXCEEDED_MODES = ['DO_NOTHING', 'CANCEL_ONLY'] as const;
export const SPOT_SYMBOL_STATUS = ['TRADING', 'END_OF_DAY', 'HALT', 'BREAK', 'CANCEL_ONLY'] as const;
export const SPOT_TICKER_TYPES = ['FULL', 'MINI'] as const;
export const SPOT_KLINE_INTERVALS = ['1s', '1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M'] as const;
/** OCO above leg types. */
export const SPOT_OCO_ABOVE_TYPES = ['STOP_LOSS_LIMIT', 'STOP_LOSS', 'LIMIT_MAKER', 'TAKE_PROFIT', 'TAKE_PROFIT_LIMIT'] as const;
/** OCO below leg types. */
export const SPOT_OCO_BELOW_TYPES = ['STOP_LOSS', 'STOP_LOSS_LIMIT', 'TAKE_PROFIT', 'TAKE_PROFIT_LIMIT'] as const;
export const SPOT_WORKING_TYPES = ['LIMIT', 'LIMIT_MAKER'] as const;

export const FUTURES_KLINE_INTERVALS = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M'] as const;
/** `continuousKlines` on USDⓈ-M additionally accepts `1s`. */
export const UM_CONTINUOUS_KLINE_INTERVALS = ['1s', ...FUTURES_KLINE_INTERVALS] as const;
export const FUTURES_DATA_PERIODS = ['5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d'] as const;
export const UM_CONTRACT_TYPES = ['PERPETUAL', 'CURRENT_QUARTER', 'NEXT_QUARTER', 'TRADIFI_PERPETUAL'] as const;
export const CM_CONTRACT_TYPES = ['PERPETUAL', 'CURRENT_QUARTER', 'NEXT_QUARTER'] as const;
export const BASIS_CONTRACT_TYPES = ['PERPETUAL', 'CURRENT_QUARTER', 'NEXT_QUARTER'] as const;
export const CM_TAKER_CONTRACT_TYPES = ['ALL', 'PERPETUAL', 'CURRENT_QUARTER', 'NEXT_QUARTER'] as const;

export const FUTURES_ORDER_TYPES = ['LIMIT', 'MARKET', 'STOP', 'STOP_MARKET', 'TAKE_PROFIT', 'TAKE_PROFIT_MARKET', 'TRAILING_STOP_MARKET'] as const;
export type FuturesOrderType = (typeof FUTURES_ORDER_TYPES)[number];
/** Since 2025-12-09 `POST /fapi/v1/order` rejects stop types (-4120); they go through `/fapi/v1/algoOrder`. */
export const UM_PLAIN_ORDER_TYPES = ['LIMIT', 'MARKET'] as const;
export const ALGO_ORDER_TYPES = ['STOP', 'STOP_MARKET', 'TAKE_PROFIT', 'TAKE_PROFIT_MARKET', 'TRAILING_STOP_MARKET'] as const;
export const UM_TIF = ['GTC', 'IOC', 'FOK', 'GTX', 'GTD', 'RPI'] as const;
export const CM_TIF = ['GTC', 'IOC', 'FOK', 'GTX'] as const;
export const POSITION_SIDES = ['BOTH', 'LONG', 'SHORT'] as const;
export const WORKING_TYPES = ['MARK_PRICE', 'CONTRACT_PRICE'] as const;
export const PRICE_MATCH = ['OPPONENT', 'OPPONENT_5', 'OPPONENT_10', 'OPPONENT_20', 'QUEUE', 'QUEUE_5', 'QUEUE_10', 'QUEUE_20'] as const;
/** Futures STP modes ("Common Definition": EXPIRE_TAKER, EXPIRE_BOTH, EXPIRE_MAKER; default EXPIRE_MAKER). NONE is spot-only. */
export const FUTURES_STP_MODES = ['EXPIRE_TAKER', 'EXPIRE_BOTH', 'EXPIRE_MAKER'] as const;
export const FUTURES_RESP_TYPES = ['ACK', 'RESULT'] as const;
export const MARGIN_TYPES = ['ISOLATED', 'CROSSED'] as const;
export const AUTO_CLOSE_TYPES = ['LIQUIDATION', 'ADL'] as const;
export const UM_INCOME_TYPES = [
  'TRANSFER', 'WELCOME_BONUS', 'REALIZED_PNL', 'FUNDING_FEE', 'COMMISSION', 'INSURANCE_CLEAR', 'REFERRAL_KICKBACK',
  'COMMISSION_REBATE', 'API_REBATE', 'CONTEST_REWARD', 'CROSS_COLLATERAL_TRANSFER', 'OPTIONS_PREMIUM_FEE',
  'OPTIONS_SETTLE_PROFIT', 'INTERNAL_TRANSFER', 'AUTO_EXCHANGE', 'DELIVERED_SETTELMENT', 'COIN_SWAP_DEPOSIT',
  'COIN_SWAP_WITHDRAW', 'POSITION_LIMIT_INCREASE_FEE', 'STRATEGY_UMFUTURES_TRANSFER', 'FEE_RETURN', 'BFUSD_REWARD',
  'SPECIAL_FUNDING_FEE',
] as const;
export const CM_INCOME_TYPES = ['TRANSFER', 'WELCOME_BONUS', 'FUNDING_FEE', 'REALIZED_PNL', 'COMMISSION', 'INSURANCE_CLEAR', 'DELIVERED_SETTELMENT'] as const;

export const UNIVERSAL_TRANSFER_TYPES = [
  'MAIN_UMFUTURE', 'MAIN_CMFUTURE', 'MAIN_MARGIN', 'UMFUTURE_MAIN', 'UMFUTURE_MARGIN', 'CMFUTURE_MAIN', 'CMFUTURE_MARGIN',
  'MARGIN_MAIN', 'MARGIN_UMFUTURE', 'MARGIN_CMFUTURE', 'ISOLATEDMARGIN_MARGIN', 'MARGIN_ISOLATEDMARGIN',
  'ISOLATEDMARGIN_ISOLATEDMARGIN', 'MAIN_FUNDING', 'FUNDING_MAIN', 'FUNDING_UMFUTURE', 'UMFUTURE_FUNDING', 'MARGIN_FUNDING',
  'FUNDING_MARGIN', 'FUNDING_CMFUTURE', 'CMFUTURE_FUNDING', 'MAIN_OPTION', 'OPTION_MAIN', 'UMFUTURE_OPTION', 'OPTION_UMFUTURE',
  'MARGIN_OPTION', 'OPTION_MARGIN', 'FUNDING_OPTION', 'OPTION_FUNDING', 'MAIN_PORTFOLIO_MARGIN', 'PORTFOLIO_MARGIN_MAIN',
] as const;
export const SUB_ACCOUNT_TYPES = ['SPOT', 'USDT_FUTURE', 'COIN_FUTURE', 'MARGIN', 'ISOLATED_MARGIN'] as const;
export const SNAPSHOT_TYPES = ['SPOT', 'MARGIN', 'FUTURES'] as const;
