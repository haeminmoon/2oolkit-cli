import type { ExchangeModule } from '../../core/types';
import { registerUpbitCommands } from './commands';
import { UPBIT_CREDENTIALS } from './credentials';

export { UpbitClient, UPBIT_BASE_URL, parseRemainingReq } from './client';
export type { UpbitCredentials, UpbitClientOptions, UpbitRequestOptions } from './client';
export type {
  UpbitOrderParams,
  UpbitCandleUnit,
  UpbitCancelAndNewParams,
  UpbitWithdrawCoinParams,
  UpbitOrder,
  UpbitAccount,
  UpbitTicker,
  UpbitOrderbook,
  UpbitCandle,
  UpbitTrade,
  UpbitMarket,
  UpbitRateLimitInfo,
  UpbitSmpType,
  UpbitTimeInForce,
  UpbitCollateral,
  UpbitLendingParams,
  UpbitBorrowMoreParams,
  UpbitAdjustCollateralParams,
  UpbitRepayLendingParams,
  UpbitRepayWithCollateralParams,
  UpbitLendingRequestLookup,
  UpbitOngoingLendingsParams,
  UpbitClosedLendingsParams,
  UpbitLendingTransactionsParams,
} from './types';
import { KEY_HELP } from './key-help';
export { UPBIT_REST_HOSTS, UPBIT_WS_HOSTS, UPBIT_WS_PATHS } from './constants';
export type { UpbitRegion, UpbitWsEndpoint } from './constants';
export { createUpbitToken, upbitHashSource, upbitBodyHashSource, encodeUpbitQuery } from './signing';
export { parseJsonLossless } from './json';
export { openUpbitStream, buildUpbitSubscription, buildUpbitListSubscriptions, UpbitWsError } from './ws';
export type { UpbitStream, UpbitStreamHandlers, UpbitWsTypeRequest, UpbitWsFormat } from './ws';
export { upbitTickSize, roundUpbitPrice, UPBIT_MIN_ORDER_TOTAL } from './ticks';

export const exchange: ExchangeModule = {
  id: 'upbit',
  name: 'Upbit',
  description: 'Korean spot exchange (KRW / BTC / USDT markets)',
  kinds: ['spot'],
  docs: ['https://docs.upbit.com/kr/reference', 'https://global-docs.upbit.com/reference'],
  credentials: UPBIT_CREDENTIALS,
  keyHelp: KEY_HELP,
  register: registerUpbitCommands,
};
