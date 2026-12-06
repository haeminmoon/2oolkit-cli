import type { ExchangeModule } from '../../core/types';
import { registerBithumbCommands } from './commands';
import { BITHUMB_CREDENTIALS } from './credentials';

export { BithumbClient, unwrapLegacy, checkEnvelope, toBithumbError, parseBithumbRateLimit } from './client';
export type { BithumbCredentials, BithumbClientOptions, BithumbRequestOptions } from './client';
export type {
  BithumbOrderParams,
  BithumbOrderV1Params,
  BithumbCandleUnit,
  BithumbTwapParams,
  BithumbWithdrawCoinParams,
  BithumbStopLimitParams,
  BithumbOrderAck,
  BithumbAccount,
  BithumbTicker,
  BithumbOrderbook,
  BithumbCandle,
  BithumbTrade,
  BithumbMarket,
  BithumbPage,
  BithumbTimeInForce,
  BithumbLegacyMarketOrderParams,
  BithumbLegacyCandleInterval,
  BithumbRateLimitInfo,
  BithumbListOrdersParams,
  BithumbPendingOrdersParams,
  BithumbOrderHistoryParams,
  BithumbSearchOrdersParams,
  BithumbTwapListParams,
  BithumbTransferListParams,
} from './types';
import { KEY_HELP } from './key-help';
export { BITHUMB_BASE_URL, BITHUMB_WS_BASE_URL, BITHUMB_WS_PATHS } from './constants';
export type { BithumbWsEndpoint } from './constants';
export { createBithumbToken, bithumbHashSource, encodeBithumbQuery, bithumbLegacySign } from './signing';
export { openBithumbStream, buildBithumbSubscription, BithumbWsError } from './ws';
export type { BithumbStream, BithumbStreamHandlers, BithumbWsTypeRequest, BithumbWsFormat } from './ws';
export { bithumbTickSize, roundBithumbPrice, bithumbOffsetPrice } from './ticks';

export const exchange: ExchangeModule = {
  id: 'bithumb',
  name: 'Bithumb',
  description: 'Korean spot exchange (KRW / BTC markets)',
  kinds: ['spot'],
  docs: ['https://apidocs.bithumb.com', 'https://apidocs.bithumb.com/v1.2.0'],
  credentials: BITHUMB_CREDENTIALS,
  keyHelp: KEY_HELP,
  register: registerBithumbCommands,
};
