import type { ExchangeModule } from '../../core/types';
import { registerBinanceCommands } from './commands';
import { BINANCE_CREDENTIALS } from './credentials';
import { loadSettings } from './commands/shared';

export { BinanceClient } from './client';
export { BinanceSpotClient } from './spot';
export { BinanceFuturesClient } from './futures';
export { BinanceCoinmClient } from './coinm';
export { BinanceWalletClient } from './wallet';
export { BinanceSubAccountClient } from './subaccount';
export { BinanceMarginClient, marginUserStreamUrl, marginRiskStreamUrl, buildMarginListenTokenSubscribe } from './margin';
export { BinanceOptionsClient, OPTIONS_HOSTS, optionsStreamRoute, optionsStreamTargets, optionsUserStreamUrl, idList as optionsIdList } from './options';
export { BinancePortfolioMarginClient, BinancePortfolioMarginProClient, PM_REST, PM_STREAM, PM_PRO_STREAM, pmUserStreamUrl, pmProUserStreamUrl } from './portfolio-margin';
export { BinanceAlgoClient } from './algo';
export { BinanceConvertClient } from './convert';
export { parseJsonLossless } from './lossless-json';
export { BinanceRestBase, BinanceApiError } from './base';
export { BinanceSigner, encodeParams, signQuery, signQueryAndBody, wsSignaturePayload, signWsParams } from './signing';
export {
  BinanceWsApi, BinanceSpotWsApi, BinanceFuturesWsApi, BinanceCoinmWsApi, createWsApi, wsApiUrl, SPOT_WS_METHODS, UM_WS_METHODS, CM_WS_METHODS, WS_API_METHODS,
} from './wsapi';
export { movePositionParams } from './subaccount';
export {
  marketStreamTargets, userStreamUrl, umStreamRoute, normalizeStreamName, openBinanceStream, openMarketStreams,
  openSpotUserDataStream, buildSpotUserDataSubscribe, MAX_STREAMS_PER_CONNECTION,
} from './stream';
export { BINANCE_HOSTS, binanceHosts } from './constants';
export { BINANCE_CREDENTIALS } from './credentials';
export type { BinanceCredentials, BinanceClientOptions, BinanceSecurity } from './base';
export type { BinanceEnv, BinanceHosts, BinanceSide, SpotOrderType, FuturesOrderType } from './constants';
export type { BinanceKeyType, BinanceSignerOptions, BinanceParams } from './signing';
export type {
  SpotNewOrderParams, SpotCancelReplaceParams, SpotSorOrderParams, SpotOrderListParams, SpotOcoListParams, SpotOtoListParams, SpotOtocoListParams,
  SpotOpoListParams, SpotOpocoListParams, SpotLegacyOcoParams,
} from './spot';
import { KEY_HELP } from './key-help';
export type { UmNewOrderParams, UmTestOrderParams, UmAlgoOrderParams, UmModifyOrderParams, PositionSide } from './futures';
export type { CmNewOrderParams, CmAlgoOrderParams, CmModifyOrderParams } from './coinm';
export type { WithdrawParams } from './wallet';
export type { MovePositionParams, SubAccountApiKeyParams } from './subaccount';
export type { WsApiProduct, WsApiMethod, WsApiRequest, WsApiSocket, BinanceWsApiOptions } from './wsapi';
export type { BinanceClientCredentials } from './client';
export type { MarginNewOrderParams, MarginNewOcoParams, MarginNewOtoParams, MarginNewOtocoParams } from './margin';
export type { OptionsNewOrderParams, OptionsBlockLeg, OptionsBatchOrder } from './options';
export type { PmNewUmOrderParams, PmNewCmOrderParams, PmNewUmAlgoOrderParams, PmNewCmAlgoOrderParams, PmNewMarginOrderParams } from './portfolio-margin';
export type { AlgoNewFuturesTwapParams, AlgoNewSpotTwapParams, AlgoNewFuturesVpParams, AlgoNewSpotVpParams } from './algo';
export type { BinanceStreamProduct, BinanceStream, BinanceStreamHandlers, StreamTarget, MarketStreamOptions } from './stream';

export const exchange: ExchangeModule = {
  id: 'binance',
  name: 'Binance',
  description:
    'Spot, margin, USDⓈ-M and COIN-M futures, European options, portfolio margin, algo (TWAP/VP), convert, wallet and sub-accounts; REST, WebSocket API and streams (HMAC / RSA / Ed25519 keys)',
  kinds: ['spot', 'perp', 'futures', 'options'],
  docs: [
    'https://developers.binance.com/docs/binance-spot-api-docs',
    'https://developers.binance.com/docs/margin_trading',
    'https://developers.binance.com/docs/derivatives/usds-margined-futures',
    'https://developers.binance.com/docs/derivatives/coin-margined-futures',
    'https://developers.binance.com/docs/derivatives/option',
    'https://developers.binance.com/docs/derivatives/portfolio-margin',
    'https://developers.binance.com/docs/derivatives/portfolio-margin-pro',
    'https://developers.binance.com/docs/algo',
    'https://developers.binance.com/docs/convert',
    'https://developers.binance.com/docs/wallet',
    'https://developers.binance.com/docs/sub_account',
  ],
  credentials: BINANCE_CREDENTIALS,
  keyHelp: KEY_HELP,
  environment: (settings) => loadSettings(settings).env,
  register: registerBinanceCommands,
};
