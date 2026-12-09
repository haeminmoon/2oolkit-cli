import type { ExchangeModule } from '../../core/types';
import { registerLighterCommands } from './commands';
import { LIGHTER_CREDENTIALS } from './credentials';
import { ActionableError } from '../../core/errors';
import { LIGHTER_ENVS, type LighterEnv } from './types';

export { LighterClient, LighterApiError, LighterUnknownOutcomeError, isDefiniteRejection, checkScheduleWindow } from './client';
export type { LighterCredentials, LighterClientOptions, LighterSendResult } from './client';
export {
  LighterSigner,
  generateLighterApiKey,
  lighterPublicKeyFromPrivateKey,
  verifyLighterSignature,
  verifyLighterAuthToken,
  lighterKeyTypeOf,
  lighterEcdsaDigest,
  lighterEcdsaKeyAddress,
  lighterApiKeyMatches,
  lighterApiKeySlotEmpty,
  LIGHTER_ECDSA_ADDRESS_DOMAIN,
  attachLighterL1Signature,
  hashLighterTxInfo,
  parseLighterTxInfo,
  buildApiKeyRestrictionsMessage,
  fastWithdrawMemo,
} from './signing';
export type { LighterSignerConfig } from './signing';
export {
  buildOrderParams,
  buildTpSlGroup,
  buildOcoGroup,
  worstPrice,
  toScaledInt,
  fromScaledInt,
  marketMeta,
  leverageToMarginFraction,
  describeOrder,
  LIGHTER_ORDER_KINDS,
} from './orders';
export type { LighterMarketMeta, LighterOrderInput, LighterOrderKind, LighterTif, LighterTpSlInput, LighterRounding } from './orders';
export {
  LighterWsClient,
  LighterOrderBookState,
  buildSubscribeMessage,
  isMessageFor,
  LIGHTER_WS_MAX_BATCH,
  LIGHTER_WS_MAX_SUBSCRIPTIONS,
  LIGHTER_WS_MAX_MARKET_IDS,
} from './ws';
import { KEY_HELP } from './key-help';
export type { LighterWsOptions, LighterWsSubscription } from './ws';
export * from './types';

export const exchange: ExchangeModule = {
  id: 'lighter',
  name: 'Lighter',
  description: 'zk-rollup perpetuals, spot & binary options DEX (Lighter mainnet/testnet and Lighter on Robinhood Chain)',
  kinds: ['perp', 'spot', 'options'],
  docs: [
    'https://docs.lighter.xyz/api',
    'https://docs.lighter.xyz/api/websocket',
    'https://docs.lighter.xyz/developers/integration-guides/signing-transactions',
    'https://docs.lighter.xyz/developers/integration-guides/api-keys',
    'https://docs.lighter.xyz/developers/integration-guides/ecdsa-api-keys',
    'https://docs.lighter.xyz/developers/binary-options/overview',
    'https://docs.lighter.xyz/developers/reference/data-structures-constants-and-errors',
  ],
  credentials: LIGHTER_CREDENTIALS,
  keyHelp: KEY_HELP,
  environment: (settings) => {
    const env = (settings.env ?? 'mainnet') as LighterEnv;
    if (!LIGHTER_ENVS.includes(env)) throw new ActionableError(`lighter env must be one of ${LIGHTER_ENVS.join(', ')}`, '2oolkit config set lighter env mainnet');
    return env;
  },
  register: registerLighterCommands,
};
