import type { ExchangeModule } from '../../core/types';
import { registerVariationalCommands } from './commands';
import { VARIATIONAL_CREDENTIALS } from './credentials';
import { ActionableError } from '../../core/errors';
import { VARIATIONAL_ENVS } from './constants';

export { VariationalClient, buildPlaceOrderBody, priceMeetsPrecision, requestTarget as variationalRequestTarget } from './client';
export type {
  VariationalCredentials,
  VariationalClientOptions,
  VariationalPlaceOrderParams,
  ChildOrderParams as VariationalChildOrderParams,
  ListPageParams as VariationalListPageParams,
  SignedRequestOptions as VariationalRequestOptions,
} from './client';
import { KEY_HELP } from './key-help';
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
  keyHelp: KEY_HELP,
  // `--env` on the command line wins over the stored setting, as it does for the request itself
  environment: (settings, options) => {
    const env = (options.env as string | undefined) ?? settings.env ?? 'mainnet';
    if (!(VARIATIONAL_ENVS as readonly string[]).includes(env)) throw new ActionableError(`unknown env "${env}"`, '2oolkit config set variational env mainnet|testnet  (or --env)');
    return env;
  },
  register: registerVariationalCommands,
};
