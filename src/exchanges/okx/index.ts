import type { ExchangeModule } from '../../core/types';
import { registerOkxCommands } from './commands';
import { OKX_CREDENTIALS } from './credentials';
import { okxEnv } from './commands/shared';
import { KEY_HELP } from './key-help';

export { OkxClient, okxBodyString, okxQueryString } from './client';
export type { OkxClientOptions, OkxCredentials, OkxRequestOptions, OkxBuiltRequest, OkxExpTimeOption, RubikCcyParams, RubikInstParams } from './client';
export { OkxApiError, toOkxApiError } from './errors';
export { OkxWebSocket, OkxWsError, okxWsRoute } from './ws';
export type { OkxWebSocketOptions } from './ws';
export { OKX_ERROR, OKX_AMBIGUOUS_CODES, OKX_REST_URL, OKX_WS_URLS, OKX_ACCOUNT, OKX_WS_TRADE_OPS } from './constants';
export type { OkxEnv, OkxWsTradeOp } from './constants';
export { okxSign, okxPrehash, okxAuthHeaders, okxWsLoginArgs, okxTimestamp } from './signing';
export * as okxUnits from './units';
export type * from './types';

export const exchange: ExchangeModule = {
  id: 'okx',
  name: 'OKX',
  description: 'Global spot, margin, perpetual, futures, options, spread and block trading exchange (V5 API; live or demo trading)',
  kinds: ['spot', 'perp', 'futures', 'options'],
  docs: ['https://www.okx.com/docs-v5/en/'],
  credentials: OKX_CREDENTIALS,
  keyHelp: KEY_HELP,
  environment: (settings) => okxEnv(settings),
  register: registerOkxCommands,
};
