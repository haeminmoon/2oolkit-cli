import type { ExchangeModule } from '../../core/types';
import { registerBybitCommands } from './commands';
import { BYBIT_CREDENTIALS } from './credentials';
import { resolveEnv } from './commands/shared';

export { BybitClient, BybitApiError, validatePlaceOrder, assertOrderLinkId } from './client';
export type { BybitCredentials, BybitClientOptions } from './client';
export { BybitRfqApi } from './rfq';
export { BybitEventApi } from './event';
export { BybitBotApi } from './bot';
export { BybitAlphaApi } from './alpha';
export { BybitWebSocket, bybitWsUrl, buildWsTradeRequest, buildSubscribeMessage, buildUnsubscribeMessage, buildPingMessage, isWsPong, isWsAuthSuccess, isWsSubscribeAck, isWsDataPush } from './ws';
export type { BybitWebSocketOptions, BybitWsChannel } from './ws';
export { buildRestAuthHeaders, buildWsAuthMessage, signMessage, signWsAuth, detectSignType, buildSignedQuery, buildSignedBody } from './signing';
export type { BybitSignType } from './signing';
export {
  roundPriceToTick,
  floorQtyToStep,
  getQtyStep,
  countDecimals,
  getPriceDigitFromTickSize,
  getAmountDigitFromQtyStep,
  convertMinutesToInterval,
  hedgePositionIdx,
  applyOrderbookPush,
  FullOrderbookSync,
  getOrderbookLevels,
  mergeTickerPush,
  orderbookTopic,
  orderbookRpiTopic,
  orderbookFullTopic,
  tickerTopic,
  klineTopic,
  publicTradeTopic,
  allLiquidationTopic,
  priceLimitTopic,
  adlAlertTopic,
  insuranceTopic,
  privateTopic,
} from './helpers';
import { KEY_HELP } from './key-help';
export { BYBIT_ERROR, BYBIT_REST_URL, BYBIT_WS_HOST, BYBIT_REGIONAL_REST_URLS, BYBIT_CATEGORIES, BATCH_LIMIT, WS_BATCH_LIMIT } from './constants';
export type { BybitEnv } from './constants';
export type * from './types';

export const exchange: ExchangeModule = {
  id: 'bybit',
  name: 'Bybit',
  description: 'Global spot and derivatives exchange (V5 unified API: spot, USDT/USDC linear, inverse, options; RFQ, bots, Web3)',
  kinds: ['spot', 'perp', 'futures', 'options'],
  docs: ['https://bybit-exchange.github.io/docs/v5/intro'],
  credentials: BYBIT_CREDENTIALS,
  keyHelp: KEY_HELP,
  environment: (settings) => resolveEnv(settings),
  register: registerBybitCommands,
};
