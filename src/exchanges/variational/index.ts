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
export { VARIATIONAL_API_URLS, VARIATIONAL_PRICES_URL, VARIATIONAL_STATS_URL, type VariationalEnv } from './constants';
export {
  VariationalPriceStream,
  VARIATIONAL_ASSET_CLASSES,
  VARIATIONAL_PRICE_MAX_PER_MESSAGE,
  VARIATIONAL_PRICE_PERP_INTERVAL,
  checkPriceInstrument as variationalCheckPriceInstrument,
  normalizePriceSymbol as variationalNormalizeSymbol,
  priceCandidates as variationalPriceCandidates,
  priceInstrumentFromKey as variationalPriceInstrumentFromKey,
  priceKey as variationalPriceKey,
  priceSymbolOf as variationalSymbolOfInstrument,
} from './prices';
export type {
  VariationalAssetClass,
  VariationalPrice,
  VariationalPriceInstrument,
  VariationalPriceRejection,
  VariationalPriceStateInfo,
  VariationalPriceStreamOptions,
  VariationalPriceStreamState,
  VariationalPriceTarget,
} from './prices';
export {
  estimateQuote as variationalEstimateQuote,
  findListing as variationalFindListing,
  quoteSpread as variationalQuoteSpread,
  quoteSpreads as variationalQuoteSpreads,
} from './stats';
export type { QuoteSpread as VariationalQuoteSpread, QuoteSpreadSize as VariationalQuoteSpreadSize, QuoteSize as VariationalQuoteSize } from './stats';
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
