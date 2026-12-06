import type { ExchangeModule } from '../../core/types';
import { registerBackpackCommands } from './commands';
import { BACKPACK_CREDENTIALS } from './credentials';

export { BackpackClient, BackpackApiError } from './client';
export type { BackpackRequestOptions } from './client';
export { BackpackWebSocket, BackpackWsError, BackpackStreams, buildWsRequest, buildWsPing } from './ws';
export type { BackpackStreamMessage, BackpackWebSocketOptions } from './ws';
export {
  buildSigningString,
  buildBatchSigningString,
  buildWsSigningString,
  encodeQueryComponent,
  publicKeyFromSecret,
  signMessage,
} from './signing';
import { KEY_HELP } from './key-help';
export { BACKPACK_BASE_URL, BACKPACK_WS_URL, INSTRUCTIONS as BACKPACK_INSTRUCTIONS } from './constants';
export type * from './types';

export const exchange: ExchangeModule = {
  id: 'backpack',
  name: 'Backpack',
  description: 'Spot, perpetuals, spot margin (borrow/lend), RFQ and tokenized stocks',
  kinds: ['spot', 'perp', 'stock'],
  docs: ['https://docs.backpack.exchange'],
  credentials: BACKPACK_CREDENTIALS,
  keyHelp: KEY_HELP,
  register: registerBackpackCommands,
};
