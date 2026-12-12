/**
 * Library entry: use exchange clients directly (bots, scripts) without the CLI layer.
 *
 *   import { OkxClient, BybitClient } from '@2oolkit/cli';          // main clients by name
 *   import { okx, lighter } from '@2oolkit/cli';                    // everything an exchange exports
 *   const signer = new lighter.LighterSigner(...);
 *
 * Each namespace mirrors `src/exchanges/<id>/index.ts` (clients, WebSocket clients, signers, builders, types).
 */
export * from './core/http';
export * from './core/errors';
export { signJwt, sha512Hex } from './core/jwt';
export type { CredentialSpec, ExchangeModule, MarketKind } from './core/types';
export { EXCHANGES, findExchange } from './exchanges/registry';
export { loadCredentials } from './credentials';
export { DEFAULT_PROFILE, activeProfile, listProfiles, setActiveProfile } from './core/config';

// ─── Per-exchange namespaces ─────────────────────────────────────────────
export * as arcus from './exchanges/arcus';
export * as backpack from './exchanges/backpack';
export * as binance from './exchanges/binance';
export * as bithumb from './exchanges/bithumb';
export * as bybit from './exchanges/bybit';
export * as flipster from './exchanges/flipster';
export * as grvt from './exchanges/grvt';
export * as hyperliquid from './exchanges/hyperliquid';
export * as kiwoom from './exchanges/kiwoom';
export * as lighter from './exchanges/lighter';
export * as okx from './exchanges/okx';
export * as pacifica from './exchanges/pacifica';
export * as qfex from './exchanges/qfex';
export * as toss from './exchanges/toss';
export * as upbit from './exchanges/upbit';
export * as variational from './exchanges/variational';

// ─── Main clients by name ────────────────────────────────────────────────
export { ArcusClient, ArcusWsClient } from './exchanges/arcus';
export { BackpackClient } from './exchanges/backpack';
export {
  BinanceClient,
  BinanceSpotClient,
  BinanceFuturesClient,
  BinanceCoinmClient,
  BinanceWalletClient,
  BinanceSubAccountClient,
  BinanceMarginClient,
  BinanceOptionsClient,
  BinancePortfolioMarginClient,
  BinancePortfolioMarginProClient,
  BinanceAlgoClient,
  BinanceConvertClient,
  BinanceSpotWsApi,
  BinanceFuturesWsApi,
  BinanceCoinmWsApi,
} from './exchanges/binance';
export { BithumbClient } from './exchanges/bithumb';
export { BybitClient, BybitWebSocket, BybitRfqApi, BybitEventApi, BybitBotApi, BybitAlphaApi } from './exchanges/bybit';
export { FlipsterClient, FlipsterStream } from './exchanges/flipster';
export { GrvtClient, GrvtWsClient } from './exchanges/grvt';
export { HyperliquidClient, HyperliquidWsClient } from './exchanges/hyperliquid';
export { KiwoomClient, KiwoomRealtime } from './exchanges/kiwoom';
export { LighterClient, LighterWsClient, LighterSigner } from './exchanges/lighter';
export { OkxClient, OkxWebSocket } from './exchanges/okx';
export { PacificaClient, PacificaWsClient } from './exchanges/pacifica';
export { QfexClient, QfexTradeSession, QfexMarketStream } from './exchanges/qfex';
export { TossClient, TossStream } from './exchanges/toss';
export { UpbitClient } from './exchanges/upbit';
export { VariationalClient, VariationalPriceStream } from './exchanges/variational';
