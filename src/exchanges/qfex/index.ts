import type { ExchangeModule } from '../../core/types';
import { registerQfexCommands } from './commands';
import { QFEX_DOCS } from './constants';
import { QFEX_CREDENTIALS } from './credentials';
import { ActionableError } from '../../core/errors';
import { QFEX_ENDPOINTS } from './constants';

export {
  QfexClient,
  cleanOrderbook,
  toIsoSeconds,
  toQfexError,
  buildTransferQuery,
  buildWithdrawBody,
  buildBuilderCodeBody,
  buildBankAccountBody,
  buildFiatWithdrawBody,
  buildBuilderReportQuery,
  buildBuilderWalletMessageQuery,
  buildBuilderWalletKeyBody,
} from './client';
export type { QfexClientOptions, QfexCredentials, QfexRawRequest, QfexHost } from './client';
export { QfexTradeSession, classifyTradeFrame, isTerminalOrderStatus } from './trade';
export type { QfexTradeSessionOptions, QfexWaitOptions, PlaceOrderResult, OrderOutcome, TradeFrame, TradeFrameKind } from './trade';
export { QfexMarketStream, buildMdsMessage } from './market-stream';
export type { QfexMarketStreamOptions, QfexMdsSubscription } from './market-stream';
export { QfexValidationError, QfexWsApiError, QfexTimeoutError, QfexDisconnectedError, QfexAuthError } from './errors';
export {
  buildAddOrderParams,
  buildStopOrderParams,
  buildModifyOrderParams,
  buildModifyStopOrderParams,
  buildCancelOrderParams,
  buildTwapParams,
  roundToTick,
  floorToLot,
  decimalsOf,
  checkOrderAgainstMarket,
  summarizeFills,
} from './orders';
export type { FillSummary, OrderCheck, RoundMode } from './orders';
export { qfexSignature, signQfexAuth, qfexRestHeaders, qfexWsAuthMessage } from './signing';
export {
  QFEX_ENDPOINTS,
  QFEX_DEFAULT_BUILDER_CODE,
  QFEX_CANDLE_RESOLUTIONS,
  QFEX_MDS_CHANNELS,
  QFEX_TRADE_CHANNELS,
  QFEX_FUNDING_NETWORKS,
  QFEX_FIAT_DEPOSIT_RAILS,
  QFEX_FIAT_WITHDRAW_RAILS,
  QFEX_HOLIDAY_MARKETS,
  isQfexRejectedStatus,
} from './constants';
export type {
  QfexEnv,
  QfexEndpoints,
  QfexSide,
  QfexOrderType,
  QfexStopOrderType,
  QfexTimeInForce,
  QfexCancelIdType,
  QfexTradeChannel,
  QfexMdsChannel,
  QfexCandleResolution,
  QfexFundingNetwork,
  QfexMarginMode,
  QfexFiatDepositRail,
  QfexFiatWithdrawRail,
  QfexBankAccountType,
  QfexHolidayMarket,
} from './constants';
import { KEY_HELP } from './key-help';
export type * from './types';

export const exchange: ExchangeModule = {
  id: 'qfex',
  name: 'QFEX',
  description: 'Perpetual futures on stocks, indices, FX and commodities (24/7 CLOB)',
  kinds: ['perp'],
  docs: QFEX_DOCS,
  credentials: QFEX_CREDENTIALS,
  keyHelp: KEY_HELP,
  environment: (settings) => {
    const env = (settings.env || 'prod').toLowerCase();
    if (!(env in QFEX_ENDPOINTS)) throw new ActionableError(`qfex: unknown env "${settings.env}"`, '2oolkit config set qfex env prod   (or uat)');
    return env;
  },
  register: registerQfexCommands,
};
