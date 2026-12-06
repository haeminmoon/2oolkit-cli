import type { ExchangeModule } from '../../core/types';
import { registerKiwoomCommands } from './commands';
import { KIWOOM_CREDENTIALS } from './credentials';
import { parseKiwoomEnv } from './constants';

// Library exports are Kiwoom-prefixed so lib.ts can re-export them next to other exchanges without clashes.
export { KiwoomClient } from './client';
export type { KiwoomCredentials, KiwoomClientOptions, KiwoomCandleResult, CandleQuery as KiwoomCandleQuery } from './client';
export { KiwoomApiMethods } from './api.generated';
export type { KiwoomApiId, KiwoomRequestMap } from './api.generated';
export {
  KiwoomRealtime,
  buildRegPacket as buildKiwoomRegPacket,
  buildRemovePacket as buildKiwoomRemovePacket,
  decodeRealtimeValues as decodeKiwoomRealtimeValues,
} from './realtime';
export type { KiwoomRealtimeOptions, RealtimeEvent as KiwoomRealtimeEvent, RealtimeItem as KiwoomRealtimeItem } from './realtime';
export { MemoryTokenStore as KiwoomMemoryTokenStore, FileTokenStore as KiwoomFileTokenStore, parseKiwoomExpiry } from './token';
export type { KiwoomToken, KiwoomTokenStore } from './token';
export {
  KIWOOM_ENDPOINTS,
  KIWOOM_REALTIME_TYPES,
  findEndpoint as findKiwoomEndpoint,
  listEndpoints as listKiwoomEndpoints,
  checkParams as checkKiwoomParams,
} from './endpoints';
export type { KiwoomEndpoint, KiwoomField, KiwoomRealtimeTypeSpec, KiwoomMarket, KiwoomCategory } from './endpoints';
export {
  buildStockOrder as buildKiwoomStockOrder,
  buildModifyOrder as buildKiwoomModifyOrder,
  buildCancelOrder as buildKiwoomCancelOrder,
  buildGoldOrder as buildKiwoomGoldOrder,
  buildUsOrder as buildKiwoomUsOrder,
  buildReserveOrder as buildKiwoomReserveOrder,
  buildReserveCancel as buildKiwoomReserveCancel,
  buildReserveModifyPrice as buildKiwoomReserveModifyPrice,
  buildReserveModifyEnd as buildKiwoomReserveModifyEnd,
  buildFractionalBuy as buildKiwoomFractionalBuy,
  buildFractionalSell as buildKiwoomFractionalSell,
  buildFractionalCancel as buildKiwoomFractionalCancel,
  buildUsReserveOrder as buildKiwoomUsReserveOrder,
  buildUsReserveCancel as buildKiwoomUsReserveCancel,
  buildCandleRequest as buildKiwoomCandleRequest,
  normalizeCandles as normalizeKiwoomCandles,
  unsigned as kiwoomUnsigned,
  signedNumber as kiwoomSignedNumber,
} from './builders';
export type {
  StockOrderInput as KiwoomStockOrderInput,
  ModifyOrderInput as KiwoomModifyOrderInput,
  CancelOrderInput as KiwoomCancelOrderInput,
  UsOrderInput as KiwoomUsOrderInput,
  ReserveOrderInput as KiwoomReserveOrderInput,
  ReserveRef as KiwoomReserveRef,
  UsReserveOrderInput as KiwoomUsReserveOrderInput,
  NormalizedCandle as KiwoomCandle,
} from './builders';
export {
  KIWOOM_REST_URLS,
  KIWOOM_WS_URLS,
  KIWOOM_WS_PATH,
  KIWOOM_LEGACY_WS_PATHS,
  ORDER_TYPES as KIWOOM_ORDER_TYPES,
  US_ORDER_TYPES as KIWOOM_US_ORDER_TYPES,
  parseKiwoomEnv,
} from './constants';
import { KEY_HELP } from './key-help';
export type { KiwoomEnv, KiwoomPayload, KiwoomCallOptions, KiwoomPage, KiwoomPagedResult } from './types';

export const exchange: ExchangeModule = {
  id: 'kiwoom',
  name: 'Kiwoom Securities',
  description: 'Korean broker REST API (키움증권): KRX/NXT stocks, credit, reservation & fractional orders, gold spot, US stocks',
  kinds: ['stock'],
  docs: ['https://openapi.kiwoom.com', 'https://github.com/Kiwoom-Securities/Kiwoom-REST-API'],
  credentials: KIWOOM_CREDENTIALS,
  keyHelp: KEY_HELP,
  environment: (settings) => (parseKiwoomEnv(settings.env) === 'real' ? 'real — REAL MONEY' : 'mock (모의투자)'),
  register: registerKiwoomCommands,
};
