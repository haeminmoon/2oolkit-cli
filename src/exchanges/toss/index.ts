import type { ExchangeModule } from '../../core/types';
import { registerTossCommands } from './commands';
import { TOSS_CREDENTIALS } from './credentials';
import { KEY_HELP } from './key-help';

export { TossClient, rateLimitGroupFor as tossRateLimitGroupFor, pathNeedsAccount as tossPathNeedsAccount } from './client';
export type { TossCredentials, TossClientOptions, TossRequestOptions, TossRateLimitInfo, TossTokenSource } from './client';
export { TossStream, buildDeclaration as buildTossStreamDeclaration, marketSubscriptions as tossMarketSubscriptions } from './stream';
export type { TossStreamOptions, TossWebSocketFactory } from './stream';
export { TossApiError, retryAfterSeconds as tossRetryAfterSeconds } from './errors';
export { TossTokenManager, MemoryTokenStore as TossMemoryTokenStore, FileTokenStore as TossFileTokenStore, issueToken as issueTossToken } from './token';
export type { TossToken, TossTokenStore, TossTokenManagerOptions } from './token';
export { buildTossOrder, buildTossOrderModify, buildTossConditionalOrder, buildTossConditionalOrderModify } from './builders';
export type { TossOrderInput, TossOrderModifyInput, TossConditionalOrderInput, TossConditionLegInput } from './builders';
export { isKrSymbol as isTossKrSymbol } from './util';
export { TOSS_BASE_URL, TOSS_WS_URL, TOSS_JWKS_PATH, TOSS_ACCOUNT_HEADER, TOKEN_ERROR_CODES as TOSS_TOKEN_ERROR_CODES, RATE_LIMIT_TPS as TOSS_RATE_LIMIT_TPS } from './constants';
export type * from './constants';
export type * from './types';
export { TOSS_CREDENTIALS } from './credentials';

export const exchange: ExchangeModule = {
  id: 'toss',
  name: 'Toss Securities',
  description: 'Korean (KRX+NXT) / US stock broker Open API (토스증권)',
  kinds: ['stock'],
  docs: [
    'https://developers.tossinvest.com/docs',
    'https://openapi.tossinvest.com/openapi-docs/overview.md',
    'https://openapi.tossinvest.com/openapi-docs/latest/openapi.json',
    'https://openapi.tossinvest.com/openapi-docs/latest/asyncapi.json',
  ],
  credentials: TOSS_CREDENTIALS,
  keyHelp: KEY_HELP,
  register: registerTossCommands,
};
