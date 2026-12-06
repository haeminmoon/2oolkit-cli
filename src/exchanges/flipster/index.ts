import type { ExchangeModule } from '../../core/types';
import { registerFlipsterCommands } from './commands';
import { FLIPSTER_CREDENTIALS } from './credentials';

export { FlipsterClient, FlipsterApiError, parseFlipsterError, parseRateLimit, validatePlaceOrder, validateTpSl } from './client';
export type { PreparedRequest } from './client';
export { FlipsterStream, topics as flipsterTopics, isDocumentedTopic, mergeStreamRow } from './ws';
export type { FlipsterStreamOptions } from './ws';
export { signFlipster, flipsterAuthHeaders, buildSortedQuery, encodeRfc3986 } from './signing';
export {
  computeAccountEquity,
  marginRows,
  convertMinutesToInterval,
  parseKlineInterval,
  intervalToMs,
  getPriceDigitFromTickSize,
  getAmountDigitFromUnitOrderQty,
  stepDecimals,
  snapToStep,
  msToNs,
  nsToMs,
} from './utils';
import { KEY_HELP } from './key-help';
export type { AccountEquity } from './utils';
export { FLIPSTER_BASE_URL, FLIPSTER_WS_URL } from './constants';
export { FLIPSTER_CREDENTIALS } from './credentials';
export type * from './types';

export const exchange: ExchangeModule = {
  id: 'flipster',
  name: 'Flipster',
  description: 'Perpetual swaps (and spot) — HMAC API; market data and streams also need an API key',
  kinds: ['perp', 'spot'],
  docs: [
    'https://api-docs.flipster.io',
    'https://api-docs.flipster.io/quick-tutorial',
    'https://api-docs.flipster.io/essential-concepts-you-must-know',
    'https://api-docs.flipster.io/web-socket',
  ],
  credentials: FLIPSTER_CREDENTIALS,
  keyHelp: KEY_HELP,
  register: registerFlipsterCommands,
};
