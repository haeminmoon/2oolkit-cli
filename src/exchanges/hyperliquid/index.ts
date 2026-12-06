import type { ExchangeModule } from '../../core/types';
import { registerHyperliquidCommands } from './commands';
import { HYPERLIQUID_CREDENTIALS } from './credentials';
import { ActionableError } from '../../core/errors';
import { HYPERLIQUID_ENV_ALIASES } from './constants';

export { HyperliquidClient, HYPERLIQUID_DEFAULT_BUILDER, approveAgentFields } from './client';
export type { SetupResult } from './client';
export { HyperliquidWsClient, decodeCompressed } from './ws';
export type { HyperliquidSubscription, HyperliquidWsMessage, HyperliquidWsOptions } from './ws';
export * as hyperliquidActions from './actions';
export {
  signL1Action as hyperliquidSignL1Action,
  signUserSignedAction as hyperliquidSignUserSignedAction,
  actionHash as hyperliquidActionHash,
  recoverL1Signer as hyperliquidRecoverL1Signer,
  recoverUserSignedSigner as hyperliquidRecoverUserSignedSigner,
  USER_SIGNED_TYPES as HYPERLIQUID_USER_SIGNED_TYPES,
} from './signing';
export type { HyperliquidSignature } from './signing';
export { HYPERLIQUID_BASE_URLS, HYPERLIQUID_WS_URLS, CANDLE_INTERVALS as HYPERLIQUID_CANDLE_INTERVALS } from './constants';
export type {
  HyperliquidCredentials,
  HyperliquidClientOptions,
  HyperliquidBuilder,
  HyperliquidEnv,
  OrderSpec as HyperliquidOrderSpec,
  OrderType as HyperliquidOrderType,
  OrderWire as HyperliquidOrderWire,
  Grouping as HyperliquidGrouping,
  AssetInfo as HyperliquidAssetInfo,
  ActionOptions as HyperliquidActionOptions,
  TwapSpec as HyperliquidTwapSpec,
  TrailingStopSpec as HyperliquidTrailingStopSpec,
  SendAssetParams as HyperliquidSendAssetParams,
  SendToEvmWithDataParams as HyperliquidSendToEvmWithDataParams,
  OutcomeOperation as HyperliquidOutcomeOperation,
  CandleInterval as HyperliquidCandleInterval,
} from './types';
import { KEY_HELP } from './key-help';

export const exchange: ExchangeModule = {
  id: 'hyperliquid',
  name: 'Hyperliquid',
  description: 'On-chain perpetuals, spot, HIP-3 dexes and outcomes',
  kinds: ['perp', 'spot'],
  docs: [
    'https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api',
    'https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint',
    'https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint',
    'https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket',
    'https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/signing',
  ],
  credentials: HYPERLIQUID_CREDENTIALS,
  keyHelp: KEY_HELP,
  environment: (settings) => {
    const env = HYPERLIQUID_ENV_ALIASES[(settings.env ?? 'mainnet').toLowerCase()];
    if (!env) throw new ActionableError(`invalid hyperliquid env "${settings.env}"`, '2oolkit config set hyperliquid env mainnet|testnet');
    return env;
  },
  register: registerHyperliquidCommands,
};
