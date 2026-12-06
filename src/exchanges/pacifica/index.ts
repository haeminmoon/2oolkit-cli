import type { ExchangeModule } from '../../core/types';
import { registerPacificaCommands } from './commands';
import { PACIFICA_CREDENTIALS } from './credentials';
import { resolvePacificaEnv } from './constants';

export { isBuilderCodeError as isPacificaBuilderCodeError, PacificaClient, unwrapPacifica } from './client';
export type { PacificaClientOptions, PacificaCredentials, PacificaPage, PacificaRateLimit } from './client';
export { PacificaWsClient, pacificaChannels } from './ws';
export type { PacificaSubscription, PacificaWsOptions, PacificaWsResponse } from './ws';
export {
  createKeypairSigner,
  generateKeypair as generatePacificaKeypair,
  prepareMessage as preparePacificaMessage,
  publicKeyFromSecret as pacificaPublicKeyFromSecret,
  signPayload as signPacificaPayload,
} from './signing';
export type { PacificaSigner } from './signing';
export * as pacificaRequests from './requests';
export type {
  PacificaBatchActionInput,
  PacificaEditOrderParams,
  PacificaLimitOrderParams,
  PacificaMarketOrderParams,
  PacificaOrderRef,
  PacificaPositionTpslParams,
  PacificaPrintOrderParams,
  PacificaRequestSpec,
  PacificaSide,
  PacificaStopLeg,
  PacificaStopOrderParams,
  PacificaStrategyParams,
  PacificaTwapOrderParams,
} from './requests';
import { KEY_HELP } from './key-help';
export type * from './types';
export { PACIFICA_REST_URLS, PACIFICA_WS_URLS } from './constants';
export type { PacificaCandleInterval, PacificaEnv, PacificaTif, PacificaTriggerPriceType } from './constants';

export const exchange: ExchangeModule = {
  id: 'pacifica',
  name: 'Pacifica',
  description: 'Solana perpetuals DEX (plus SOL-USDC spot, unified margin)',
  kinds: ['perp', 'spot'],
  docs: [
    'https://docs.pacifica.fi/api-documentation/api',
    'https://docs.pacifica.fi/api-documentation/api/signing/implementation',
    'https://docs.pacifica.fi/api-documentation/api/websocket',
    'https://docs.pacifica.fi/programs/builder-program',
    'https://github.com/pacifica-fi/python-sdk',
  ],
  credentials: PACIFICA_CREDENTIALS,
  keyHelp: KEY_HELP,
  environment: (settings) => resolvePacificaEnv(settings.env),
  register: registerPacificaCommands,
};
