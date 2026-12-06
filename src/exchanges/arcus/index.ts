import type { ExchangeModule } from '../../core/types';
import { registerArcusCommands } from './commands';
import { ARCUS_CREDENTIALS } from './credentials';
import { envFromSettings } from './commands/shared';

export { ArcusClient, withTimestamp, validateGrouping } from './client';
export type { ArcusCredentials, ArcusClientOptions, ArcusWsSignedRequest } from './client';
export { ArcusWsClient, buildSubscribeMessage, buildUnsubscribeMessage, buildGetMessage, buildPostMessage, candlesChannelId } from './ws';
export type { ArcusWsClientOptions, ArcusWsSubscribeOptions, ArcusWsSubscribeMessage, ArcusWsRpcResponse } from './ws';
export {
  apiKeyFromSecret,
  deriveApiKeyPair,
  generateApiKeyPair,
  signEd25519,
  verifyEd25519,
  placeOrderPayload,
  cancelOrderPayload,
  modifyOrderPayload,
  transferPayload,
  withdrawPayload,
  legacyMessage,
  canonicalJson,
  toEngineInt,
} from './signing';
export type { ApiKeyPair } from './signing';
export { resolveTradingKey } from './key';
export type { TradingKeyResolution } from './key';
export { effectiveMarginFraction, roundPriceToTick, floorSizeToStep, tickForPrice, maxLeverage, marketProtectivePrice, triggerProtectivePrice } from './margin';
export {
  ARCUS_HTTP_URL,
  ARCUS_WS_URL,
  ARCUS_CHAIN_ID,
  ARCUS_BRIDGE_VAULT,
  ALL_SUBACCOUNTS,
  DEFAULT_KEY_LABEL,
  CANDLE_TIMEFRAMES,
} from './constants';
import { KEY_HELP } from './key-help';
export type { ArcusEnv, OrderSide, OrderType, TimeInForce, TpslType, BatchGrouping, CandleTimeframe, WsChannel } from './constants';
export type * from './types';

export const exchange: ExchangeModule = {
  id: 'arcus',
  name: 'Arcus',
  description: 'Perpetuals DEX on Robinhood Chain (crypto, stocks, indices, commodities)',
  kinds: ['perp'],
  docs: [
    'https://docs.arcus.xyz/api-reference/introduction',
    'https://docs.arcus.xyz/api-reference/authentication',
    'https://docs.arcus.xyz/api-reference/websocket',
    'https://docs.arcus.xyz/api-reference/channels',
    'https://docs.arcus.xyz/api-reference/rate-limits',
  ],
  credentials: ARCUS_CREDENTIALS,
  keyHelp: KEY_HELP,
  environment: (settings) => envFromSettings(settings),
  register: registerArcusCommands,
};
