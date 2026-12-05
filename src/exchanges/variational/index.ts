import type { ExchangeModule } from '../../core/types';
import { registerVariationalCommands } from './commands';
import { VARIATIONAL_CREDENTIALS } from './credentials';

export { VariationalClient, buildPlaceOrderBody, priceMeetsPrecision, requestTarget as variationalRequestTarget } from './client';
export type {
  VariationalCredentials,
  VariationalClientOptions,
  VariationalPlaceOrderParams,
  ChildOrderParams as VariationalChildOrderParams,
  ListPageParams as VariationalListPageParams,
  SignedRequestOptions as VariationalRequestOptions,
} from './client';
export { VARIATIONAL_API_URLS, VARIATIONAL_STATS_URL, type VariationalEnv } from './constants';
export { canonicalString as variationalCanonicalString, derivePublicKey as variationalPublicKey } from './signing';
export type * as VariationalTypes from './types';

export const exchange: ExchangeModule = {
  id: 'variational',
  name: 'Variational',
  description: 'Omni peer-to-peer perpetuals and swaps (RFQ against the OLP)',
  kinds: ['perp'],
  docs: [
    'https://docs.variational.io/api-documentation/overview',
    'https://docs.variational.io/api-documentation/usage',
    'https://docs.variational.io/api-documentation/authentication',
    'https://docs.variational.io/api-documentation/examples',
    'https://docs.variational.io/api-specification/authentication',
    'https://docs.variational.io/api-specification/orders',
    'https://docs.variational.io/technical-documentation/api',
  ],
  credentials: VARIATIONAL_CREDENTIALS,
  register: registerVariationalCommands,
};
