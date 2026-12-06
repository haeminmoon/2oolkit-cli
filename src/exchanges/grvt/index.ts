import type { ExchangeModule } from '../../core/types';
import { registerGrvtCommands } from './commands';
import { GRVT_CREDENTIALS } from './credentials';
import { resolveGrvtEnv } from './constants';

export { GrvtClient, toExchangeError, bridgeWithdrawBody } from './client';
export type { GrvtClientOptions, GrvtCredentials, GrvtObject, GrvtRateLimit, GrvtSessionInfo } from './client';
export { GrvtWsClient, subscribeParams } from './ws';
export type { GrvtFeedMessage, GrvtSubscribeOptions, GrvtSubscribeResult, GrvtWsOptions } from './ws';
export { GrvtSigner, scaleDecimal, generateClientOrderId, EIP712_TYPES, grvtDomain } from './signing';
export type { InstrumentMeta as GrvtInstrumentMeta, CurrencyMeta as GrvtCurrencyMeta } from './signing';
export { MemorySessionStore } from './session';
export type { GrvtSession, GrvtSessionStore } from './session';
export {
  buildGrvtOrder,
  buildBracketOrders,
  buildTpslOrders,
  buildTransferRequest,
  buildWithdrawalRequest,
  buildVaultInvestRequest,
  buildVaultRedeemRequest,
  buildVaultBurnRequest,
  checkOrderLimits,
  assertOrderLimits,
  GrvtOrderCheckError,
  validateBulkCreate,
  marketSelector,
  candleSelector,
  accountSelector,
} from './builders';
import { KEY_HELP } from './key-help';
export type { OrderCheckInstrument, OrderCheckRejection, BulkCreateShape, VaultInvestInput, VaultRedeemInput } from './builders';
export { GRVT_ENVIRONMENTS, DEFAULT_BROKER, BROKER_TAGS } from './constants';
export type { GrvtEnvName, GrvtEnvironment, GrvtKind, GrvtTimeInForce, GrvtPositionMarginType, GrvtWalletType } from './constants';
export type * from './types';

export const exchange: ExchangeModule = {
  id: 'grvt',
  name: 'GRVT',
  description: 'Crypto derivatives exchange (perps, spot swaps, stable-funding perps, strategies/vaults)',
  kinds: ['perp', 'spot'],
  docs: [
    'https://developers.grvt.io/llms.txt',
    'https://developers.grvt.io/reference/index',
    'https://developers.grvt.io/guides/signing',
    'https://github.com/gravity-technologies/grvt-sdk-typescript/blob/main/contract/contract.json',
    'https://github.com/gravity-technologies/api-spec',
  ],
  credentials: GRVT_CREDENTIALS,
  keyHelp: KEY_HELP,
  environment: (settings) => resolveGrvtEnv(settings.env),
  register: registerGrvtCommands,
};
