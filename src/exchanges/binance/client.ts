import { BinanceAlgoClient } from './algo';
import type { BinanceClientOptions, BinanceCredentials } from './base';
import { BinanceCoinmClient } from './coinm';
import { BinanceConvertClient } from './convert';
import { BinanceFuturesClient } from './futures';
import { BinanceMarginClient } from './margin';
import { BinanceOptionsClient } from './options';
import { BinancePortfolioMarginClient, BinancePortfolioMarginProClient } from './portfolio-margin';
import { BinanceSigner } from './signing';
import { BinanceSpotClient } from './spot';
import { BinanceSubAccountClient } from './subaccount';
import { BinanceWalletClient } from './wallet';
import { createWsApi, type BinanceWsApi, type BinanceWsApiOptions, type WsApiProduct } from './wsapi';

/**
 * Credentials for the aggregate client. `futures` optionally overrides the key used by the USDⓈ-M / COIN-M
 * clients (and their WebSocket APIs): Spot Testnet keys (testnet.binance.vision) do not work on the futures demo
 * hosts that `env: 'testnet'` uses, which need a Demo Trading key (demo.binance.com).
 */
export interface BinanceClientCredentials extends BinanceCredentials {
  futures?: BinanceCredentials;
}

/**
 * All Binance product clients sharing one credential set / signer:
 *
 *   const bn = new BinanceClient({ apiKey, privateKey: pem }, { env: 'testnet', autoSyncTime: true });
 *   await bn.futures.markPrice({ symbol: 'BTCUSDT' });
 *   await bn.spot.newOrder({ symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', timeInForce: 'GTC', quantity: '0.001', price: '50000' });
 *
 * Each product client can also be constructed on its own.
 */
export class BinanceClient {
  readonly spot: BinanceSpotClient;
  readonly futures: BinanceFuturesClient;
  readonly coinm: BinanceCoinmClient;
  readonly wallet: BinanceWalletClient;
  readonly subaccount: BinanceSubAccountClient;
  /** Cross / isolated margin (/sapi, prod only). */
  readonly margin: BinanceMarginClient;
  /** European options (/eapi); testnet uses the futures demo key like \`futures\`. */
  readonly options: BinanceOptionsClient;
  /** Portfolio Margin (/papi, prod only). */
  readonly pm: BinancePortfolioMarginClient;
  /** Portfolio Margin Pro (/sapi, prod only). */
  readonly pmPro: BinancePortfolioMarginProClient;
  /** Spot / futures TWAP and VP algo orders (/sapi, prod only). */
  readonly algo: BinanceAlgoClient;
  /** Convert quotes and limit orders (/sapi, prod only). */
  readonly convert: BinanceConvertClient;

  private readonly sharedCreds: BinanceCredentials;
  private readonly futuresCreds: BinanceCredentials;
  private readonly commonOpts: BinanceClientOptions;

  constructor(creds: BinanceClientCredentials = {}, opts: BinanceClientOptions = {}) {
    const signer =
      creds.signer ??
      (creds.privateKey || creds.secretKey
        ? new BinanceSigner({ secretKey: creds.secretKey, privateKey: creds.privateKey, privateKeyPassphrase: creds.privateKeyPassphrase })
        : undefined);
    const shared: BinanceCredentials = { apiKey: creds.apiKey, signer };
    const f = creds.futures;
    const futuresCreds: BinanceCredentials = f && (f.apiKey || f.signer || f.secretKey || f.privateKey)
      ? {
          apiKey: f.apiKey ?? creds.apiKey,
          signer: f.signer ?? (f.privateKey || f.secretKey ? new BinanceSigner({ secretKey: f.secretKey, privateKey: f.privateKey, privateKeyPassphrase: f.privateKeyPassphrase }) : signer),
        }
      : shared;
    // baseUrl overrides are per product; don't apply one product's URL to the others.
    const { baseUrl: _ignored, ...common } = opts;
    this.sharedCreds = shared;
    this.futuresCreds = futuresCreds;
    this.commonOpts = common;
    this.spot = new BinanceSpotClient(shared, common);
    this.futures = new BinanceFuturesClient(futuresCreds, common);
    this.coinm = new BinanceCoinmClient(futuresCreds, common);
    this.wallet = new BinanceWalletClient(shared, common);
    this.subaccount = new BinanceSubAccountClient(shared, common);
    this.margin = new BinanceMarginClient(shared, common);
    this.options = new BinanceOptionsClient(futuresCreds, common);
    this.pm = new BinancePortfolioMarginClient(shared, common);
    this.pmPro = new BinancePortfolioMarginProClient(shared, common);
    this.algo = new BinanceAlgoClient(shared, common);
    this.convert = new BinanceConvertClient(shared, common);
  }

  /** A new WebSocket API client (one socket each) for spot / futures / coinm, sharing these credentials and env. */
  wsApi(product: WsApiProduct, opts: BinanceWsApiOptions = {}): BinanceWsApi {
    const creds = product === 'spot' ? this.sharedCreds : this.futuresCreds;
    return createWsApi(product, creds, { env: this.commonOpts.env, recvWindow: this.commonOpts.recvWindow, timeOffsetMs: this.commonOpts.timeOffsetMs, now: this.commonOpts.now, ...opts });
  }
}

export { BinanceSpotClient, BinanceFuturesClient, BinanceCoinmClient, BinanceWalletClient, BinanceSubAccountClient };
export { BinanceMarginClient, BinanceOptionsClient, BinancePortfolioMarginClient, BinancePortfolioMarginProClient, BinanceAlgoClient, BinanceConvertClient };
