import { namedCode } from '../../core/codes';
import { HttpError, requestRaw, type HttpMethod } from '../../core/http';
import { ExchangeError } from '../../core/errors';
import {
  DEFAULT_ORDER_TTL_MS,
  DEFAULT_SIGNATURE_TTL_MS,
  EDGE,
  GRVT_ENVIRONMENTS,
  INSTRUMENT_HASH_FALLBACK,
  MAX_CANCEL_TTL_MS,
  WALLET_LOGIN_TTL_MS,
  resolveGrvtEnv,
  type GrvtEnvironment,
  type GrvtFundingAggType,
  type GrvtPositionMarginType,
  type GrvtTransferType,
} from './constants';
import {
  assertOrderLimits,
  buildGrvtOrder,
  buildTransferRequest,
  buildVaultBurnRequest,
  buildVaultInvestRequest,
  buildVaultRedeemRequest,
  buildWithdrawalRequest,
  inferGateway,
  isReadRoute,
  kindParams,
  normalizePath,
  rangeParams,
  resolveCandleInterval,
  toList,
  toNanos,
  unwrapResult,
  validateBulkCreate,
  type GrvtGateway,
  type OrderContext,
  type VaultInvestInput,
  type VaultRedeemInput,
} from './builders';
import {
  ACCOUNT_ID_HEADER,
  SESSION_DEFAULT_LIFETIME_MS,
  isSessionFresh,
  parseSessionCookie,
  sessionHeaders,
  sessionKey,
  type GrvtSession,
  type GrvtSessionStore,
} from './session';
import { GrvtSigner, expirationIn, randomNonce, type CurrencyMeta, type InstrumentMeta } from './signing';
import { GrvtWsClient } from './ws';
import { hideFromInspection } from '../../core/inspect';
import type {
  GrvtAlgoOrder,
  GrvtAuthorizeBuilderRequest,
  GrvtBridgeQuote,
  GrvtBridgeQuoteRequest,
  GrvtBridgeWithdrawalInfo,
  GrvtCandleParams,
  GrvtCurrency,
  GrvtFundingRateParams,
  GrvtHistoryParams,
  GrvtInstrument,
  GrvtKindFilter,
  GrvtOrder,
  GrvtOrderInput,
  GrvtPage,
  GrvtPositionHistoryParams,
  GrvtRfq,
  GrvtSignature,
  GrvtTimeRange,
  GrvtTransferInput,
  GrvtTransferRequest,
  GrvtVaultBurnRequest,
  GrvtVaultInvestRequest,
  GrvtVaultRedeemRequest,
  GrvtWalletHistoryParams,
  GrvtWithdrawalInput,
  GrvtWithdrawalRequest,
} from './types';

/**
 * GRVT REST client (perpetuals, spot swaps, stable-funding perps, vaults) — market data, trading, positions,
 * account, transfers, withdrawals, bridge withdrawals and deposit addresses. Docs: https://developers.grvt.io
 *
 * Gateway RPCs are `POST {gateway}/full/v{n}/<route>` with a JSON body (full field names):
 *   - market data: https://market-data.grvt.io (public)
 *   - trading:     https://trades.grvt.io (session cookie + X-Grvt-Account-Id from login)
 *   - edge:        https://edge.grvt.io (login, builder authorization, deposit addresses, bridge withdrawals)
 * Orders, transfers, withdrawals, leverage/margin changes and vault calls are EIP-712 signed with the signing key.
 *
 * Responses: `{ result: X }` is unwrapped to X; paginated `{ result, next }` and other shapes
 * (`{ ack }`, `{ result, tier }`, …) are returned as is. Gateway errors (non-2xx `{code,message,status}`) and edge
 * errors (`{code:"err_…",message}`, `{status:"failure",error}`, `{status,message}`, plain text) throw ExchangeError.
 */

export interface GrvtCredentials {
  /** API key (login → session cookie). Not needed with `loginMethod: 'wallet'`. */
  apiKey?: string;
  /** Private key of the API key's signer (EIP-712). */
  apiSecret?: string;
  /** Default trading account (sub account id, uint64). */
  subAccountId?: string;
}

export interface GrvtClientOptions {
  /** `prod` (default) or `testnet`. */
  env?: string;
  /** Override gateway URLs / chain id (local gateway, proxies). */
  urls?: Partial<Omit<GrvtEnvironment, 'name'>>;
  /** Session cache shared across processes (the CLI passes a file store). In-memory when omitted. */
  sessionStore?: GrvtSessionStore;
  /**
   * `api_key` (default): POST /auth/api_key/login. `wallet`: POST /auth/wallet/login with a WalletLogin signature
   * from `apiSecret` (the wallet must be registered on the account).
   */
  loginMethod?: 'api_key' | 'wallet';
  /** `metadata.broker` attached to orders. Left out, `""` or a word that means none (`none`, `off`, …: see `namedCode`): no tag is sent. */
  broker?: string;
  /** Builder main account id attached to orders (orders are then signed as OrderWithBuilderFee). */
  builder?: string;
  /** Builder fee in percent ("0.001" = 0.001%). */
  builderFee?: string;
  /** Order signature lifetime (GTT orders expire with it). Default 28 days. */
  orderTtlMs?: number;
  /** Lifetime of transfer/withdrawal/leverage/margin/vault signatures. Default 24 hours. */
  signatureTtlMs?: number;
  /** Run the documented pre-send order checks (min size, tick, min notional, size step) before signing. Default true. */
  checkOrders?: boolean;
  timeoutMs?: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type GrvtObject = Record<string, any>;

export interface GrvtSessionInfo {
  env: string;
  loginMethod: 'api_key' | 'wallet';
  accountId?: string;
  fundingAccountAddress?: string;
  /** Sub account the API key belongs to (login body), when it was created for one. */
  keySubAccountId?: string;
  issuedAt: string;
  expiresAt: string;
  signer?: string;
  subAccountId?: string;
}

/** `X-RateLimit-Limit` / `X-RateLimit-Remaining` of the last gateway response (docs: Rate limits). */
export interface GrvtRateLimit {
  limit?: number;
  remaining?: number;
}

export class GrvtClient {
  readonly env: GrvtEnvironment;
  /** Rate-limit headers of the most recent response that carried them. */
  lastRateLimit?: GrvtRateLimit;
  private session?: GrvtSession;
  private loginInflight?: Promise<GrvtSession>;
  private signerInstance?: GrvtSigner;
  private readonly instrumentCache = new Map<string, InstrumentMeta>();
  private currencyCache?: Map<string, CurrencyMeta>;
  private readonly broker: string;

  constructor(
    private readonly creds: GrvtCredentials = {},
    private readonly opts: GrvtClientOptions = {},
  ) {
    hideFromInspection(this, 'creds', 'session', 'signerInstance'); // not listed by console.log / JSON.stringify
    const base = GRVT_ENVIRONMENTS[resolveGrvtEnv(opts.env)];
    this.env = { ...base, ...opts.urls, name: base.name };
    this.broker = namedCode(opts.broker) ?? '';
  }

  get loginMethod(): 'api_key' | 'wallet' {
    return this.opts.loginMethod ?? 'api_key';
  }

  /** Configured sub account, else the one the API key was created for (known after login). */
  get subAccountId(): string | undefined {
    return this.creds.subAccountId ?? this.session?.subAccountId;
  }

  /** Context used to build orders (sub account, broker, builder, TTL). */
  get orderContext(): OrderContext {
    return {
      subAccountId: this.subAccountId,
      broker: this.broker,
      builder: this.opts.builder,
      builderFee: this.opts.builderFee,
      orderTtlMs: this.opts.orderTtlMs ?? DEFAULT_ORDER_TTL_MS,
    };
  }

  get signatureTtlMs(): number {
    return this.opts.signatureTtlMs ?? DEFAULT_SIGNATURE_TTL_MS;
  }

  // ─── Market data (public) ──────────────────────────────────────────────

  /** POST /full/v1/instrument */
  async getInstrument(instrument: string): Promise<GrvtInstrument> {
    return this.md('instrument', { instrument });
  }

  /** POST /full/v1/all_instruments — `kinds` empty = PERPETUAL only (server default). */
  async getAllInstruments(params: { kinds?: string[]; isActive?: boolean } = {}): Promise<GrvtInstrument[]> {
    return this.md('all_instruments', { kinds: kindParams({ kind: params.kinds }).kind, is_active: params.isActive });
  }

  /** POST /full/v1/instruments — filtered list (kind/base/quote; empty = all; limit default 500, max 100000). */
  async getInstruments(params: GrvtKindFilter & { isActive?: boolean; limit?: number } = {}): Promise<GrvtInstrument[]> {
    return this.md('instruments', { ...kindParams(params), is_active: params.isActive, limit: params.limit });
  }

  /** POST /full/v1/currency — currency ids and balance decimals (used for transfer/withdrawal/vault signing). */
  async getCurrencies(): Promise<GrvtCurrency[]> {
    return this.md('currency', {});
  }

  /** POST /full/v1/sfp_trading_schedule — stable-funding-perp trading sessions and holidays. */
  async getSfpTradingSchedule(): Promise<GrvtObject> {
    return this.md('sfp_trading_schedule', {});
  }

  /** POST /full/v1/supported_assets — currencies per wallet type. */
  async getSupportedAssets(): Promise<GrvtObject> {
    return this.md('supported_assets', {});
  }

  /** POST /full/v1/margin_rules — max position size and risk brackets of an instrument. */
  async getMarginRules(instrument: string): Promise<GrvtObject> {
    return this.md('margin_rules', { instrument });
  }

  /** POST /full/v1/get_all_collateral_asset_info */
  async getAllCollateralAssetInfo(): Promise<GrvtObject> {
    return this.md('get_all_collateral_asset_info', {});
  }

  /** POST /full/v1/mini — best bid/ask, last, mark, index. */
  async getMiniTicker(instrument: string): Promise<GrvtObject> {
    return this.md('mini', { instrument });
  }

  /** POST /full/v1/ticker — mini ticker + 24h stats, funding rate (in %), open interest. */
  async getTicker(instrument: string): Promise<GrvtObject> {
    return this.md('ticker', { instrument });
  }

  /** POST /full/v1/book — depth 10, 50, 100 or 500 (required; 3031 without it). */
  async getOrderbook(instrument: string, depth = 10): Promise<GrvtObject> {
    return this.md('book', { instrument, depth });
  }

  /**
   * POST /full/v1/trade — most recent public trades (limit ≤ 1000). `limit` is required on the wire: without it
   * the gateway returns an empty list (live probe), so the documented default 500 is sent.
   */
  async getTrades(instrument: string, limit = 500): Promise<GrvtObject[]> {
    return this.md('trade', { instrument, limit });
  }

  /** POST /full/v1/trade_history — paginated public trades (last three months). */
  async getTradeHistory(params: GrvtTimeRange & { instrument: string }): Promise<GrvtPage> {
    return this.md('trade_history', { instrument: params.instrument, ...rangeParams(params) });
  }

  /** POST /full/v1/kline — candles, newest first (limit ≤ 1000; follow `next`). `type` is required (1003 without). */
  async getCandles(params: GrvtCandleParams): Promise<GrvtPage> {
    return this.md('kline', {
      instrument: params.instrument,
      interval: resolveCandleInterval(params.interval),
      type: params.type ?? 'TRADE',
      ...rangeParams(params),
    });
  }

  /** POST /full/v1/funding — historical funding rates (in %). */
  async getFundingRate(params: GrvtFundingRateParams): Promise<GrvtPage> {
    return this.md('funding', { instrument: params.instrument, ...rangeParams(params), agg_type: params.aggType });
  }

  /** GET /time — server time in unix ms. */
  async getServerTime(): Promise<{ server_time: number }> {
    return this.send<{ server_time: number }>('GET', 'md', '/time', { auth: false, unwrap: false });
  }

  // ─── Session ───────────────────────────────────────────────────────────

  /** Log in now (API key, or WalletLogin signature with `loginMethod: 'wallet'`) and cache the session. */
  async login(): Promise<GrvtSession> {
    this.loginInflight ??= (this.loginMethod === 'wallet' ? this.doWalletLogin() : this.doLogin()).finally(() => (this.loginInflight = undefined));
    return this.loginInflight;
  }

  /** Current session, logging in when there is none or it is due for renewal. */
  async ensureSession(): Promise<GrvtSession> {
    if (isSessionFresh(this.session)) return this.session;
    const key = this.storeKey();
    if (this.opts.sessionStore && key) {
      const stored = await this.opts.sessionStore.load(key);
      if (isSessionFresh(stored)) {
        this.session = stored;
        return stored;
      }
    }
    return this.login();
  }

  /** Drop the cached session (memory and store). Local only: the server session ends at its expiry. */
  async logout(): Promise<void> {
    this.session = undefined;
    const key = this.storeKey();
    if (this.opts.sessionStore?.clear && key) await this.opts.sessionStore.clear(key);
  }

  /** Session details without the cookie (logs in when needed). */
  async getSessionInfo(): Promise<GrvtSessionInfo> {
    const s = await this.ensureSession();
    return {
      env: this.env.name,
      loginMethod: this.loginMethod,
      accountId: s.accountId,
      fundingAccountAddress: s.fundingAccountAddress,
      keySubAccountId: s.subAccountId,
      issuedAt: new Date(s.issuedAt).toISOString(),
      expiresAt: new Date(s.expiresAt).toISOString(),
      signer: this.creds.apiSecret ? this.signer().address : undefined,
      subAccountId: this.subAccountId,
    };
  }

  /** Main (funding) account address: from the login response, else funding_account_summary. */
  async getMainAccountId(): Promise<string> {
    const s = await this.ensureSession();
    if (s.fundingAccountAddress) return s.fundingAccountAddress;
    const summary = await this.getFundingAccountSummary();
    const id = summary?.result?.main_account_id ?? summary?.main_account_id;
    if (!id) throw new ExchangeError('grvt', undefined, 'could not resolve the main account id');
    return id;
  }

  // ─── Orders ────────────────────────────────────────────────────────────

  /** High-level order → unsigned wire order using this client's sub account / broker / builder defaults. */
  buildOrder(input: GrvtOrderInput): GrvtOrder {
    return buildGrvtOrder(input, this.orderContext);
  }

  /**
   * Sign a wire order (fills signer, nonce, expiration, chain_id when absent). Runs the documented pre-send
   * checks first (unless `checkOrders: false`): a failing order throws GrvtOrderCheckError and nothing is signed.
   */
  async signOrder(order: GrvtOrder): Promise<GrvtOrder> {
    const metas = await this.instrumentMetas(order.legs.map((l) => l.instrument));
    if (this.opts.checkOrders !== false) assertOrderLimits(order, metas);
    return this.signer().signOrder(order, metas, { ttlMs: this.orderContext.orderTtlMs });
  }

  /** Run the pre-send checks on a wire order (fetches instrument limits). */
  async checkOrder(order: GrvtOrder): Promise<void> {
    assertOrderLimits(order, await this.instrumentMetas(order.legs.map((l) => l.instrument)));
  }

  /** POST /full/v1/create_order — build, sign and submit one order. */
  async createOrder(input: GrvtOrderInput): Promise<GrvtOrder> {
    return this.createOrderRaw(this.buildOrder(input));
  }

  /** POST /full/v1/create_order with a wire order; signed here unless it already carries r/s. */
  async createOrderRaw(order: GrvtOrder): Promise<GrvtOrder> {
    const signed = order.signature?.r && order.signature?.s ? order : await this.signOrder(order);
    return this.td('create_order', { order: signed });
  }

  /** POST /full/v1/cancel_order — by order_id or client_order_id (TTL ≤ 5000 ms guards against cancel-before-create). */
  async cancelOrder(params: { orderId?: string; clientOrderId?: string; timeToLiveMs?: number; subAccountId?: string }): Promise<GrvtObject> {
    if (!params.orderId && !params.clientOrderId) throw new ExchangeError('grvt', undefined, 'orderId or clientOrderId is required');
    if (params.timeToLiveMs !== undefined && (params.timeToLiveMs < 0 || params.timeToLiveMs > MAX_CANCEL_TTL_MS)) {
      throw new ExchangeError('grvt', 2301, `time_to_live_ms must be 0-${MAX_CANCEL_TTL_MS}`);
    }
    return this.td('cancel_order', {
      sub_account_id: this.sub(params.subAccountId),
      order_id: params.orderId,
      client_order_id: params.clientOrderId,
      time_to_live_ms: params.timeToLiveMs !== undefined ? String(params.timeToLiveMs) : undefined,
    });
  }

  /** POST /full/v1/cancel_all_orders — optional kind/base/quote filters. */
  async cancelAllOrders(params: GrvtKindFilter & { subAccountId?: string } = {}): Promise<GrvtObject> {
    return this.td('cancel_all_orders', { sub_account_id: this.sub(params.subAccountId), ...kindParams(params) });
  }

  /** POST /full/v1/order — by order_id or client_order_id. */
  async getOrder(params: { orderId?: string; clientOrderId?: string; subAccountId?: string }): Promise<GrvtOrder> {
    if (!params.orderId && !params.clientOrderId) throw new ExchangeError('grvt', undefined, 'orderId or clientOrderId is required');
    return this.td('order', {
      sub_account_id: this.sub(params.subAccountId),
      order_id: params.orderId,
      client_order_id: params.clientOrderId,
    });
  }

  /** POST /full/v1/open_orders */
  async getOpenOrders(params: GrvtKindFilter & { subAccountId?: string } = {}): Promise<GrvtOrder[]> {
    return this.td('open_orders', { sub_account_id: this.sub(params.subAccountId), ...kindParams(params) });
  }

  /** POST /full/v1/order_history — paginated, newest first. */
  async getOrderHistory(params: GrvtHistoryParams = {}): Promise<GrvtPage<GrvtOrder>> {
    return this.td('order_history', { sub_account_id: this.sub(params.subAccountId), ...kindParams(params), ...rangeParams(params) });
  }

  /**
   * POST /full/v2/bulk_orders — bulk create (incl. OCO / OTO / OTOCO TP-SL groups), bulk cancel, or
   * cancel-replace (orders + ids). Each order is signed on its own. Up to 100 entries per list.
   */
  async bulkOrders(params: {
    orders?: (GrvtOrderInput | GrvtOrder)[];
    orderIds?: string[];
    clientOrderIds?: string[];
    timeToLiveMs?: number;
    subAccountId?: string;
  }): Promise<GrvtObject> {
    return this.td('bulk_orders', await this.prepareBulkOrders(params), 2);
  }

  /** Build + check + sign a bulk_orders request without sending it. */
  async prepareBulkOrders(params: {
    orders?: (GrvtOrderInput | GrvtOrder)[];
    orderIds?: string[];
    clientOrderIds?: string[];
    timeToLiveMs?: number;
    subAccountId?: string;
  }): Promise<GrvtObject> {
    if (params.orderIds?.length && params.clientOrderIds?.length) {
      throw new ExchangeError('grvt', undefined, 'pass orderIds or clientOrderIds, not both');
    }
    for (const list of [params.orders, params.orderIds, params.clientOrderIds]) {
      if ((list?.length ?? 0) > 100) throw new ExchangeError('grvt', undefined, 'bulk_orders takes at most 100 entries per list');
    }
    const sub = this.sub(params.subAccountId);
    const wires = (params.orders ?? []).map((o) => ('legs' in o ? o : this.buildOrder({ ...o, subAccountId: o.subAccountId ?? sub })));
    // Create-only requests must be one documented shape; cancel-replace follows its own pairing rules.
    if (wires.length && !params.orderIds?.length && !params.clientOrderIds?.length) validateBulkCreate(wires);
    const orders: GrvtOrder[] = [];
    for (const wire of wires) orders.push(wire.signature?.r ? wire : await this.signOrder(wire));
    return {
      sub_account_id: sub,
      orders,
      order_i_ds: params.orderIds ?? [],
      client_order_i_ds: params.clientOrderIds ?? [],
      time_to_live_ms: params.timeToLiveMs !== undefined ? String(params.timeToLiveMs) : undefined,
    };
  }

  /** Cancel-replace one order (bulk_orders): the replacement gets a new order_id. */
  async replaceOrder(params: { orderId?: string; clientOrderId?: string; order: GrvtOrderInput | GrvtOrder; subAccountId?: string }): Promise<GrvtObject> {
    if (!params.orderId && !params.clientOrderId) throw new ExchangeError('grvt', undefined, 'orderId or clientOrderId is required');
    return this.bulkOrders({
      orders: [params.order],
      orderIds: params.orderId ? [params.orderId] : undefined,
      clientOrderIds: params.clientOrderId ? [params.clientOrderId] : undefined,
      subAccountId: params.subAccountId,
    });
  }

  /**
   * POST /full/v1/cancel_on_disconnect — dead-man switch. Countdown in ms (1000-300999, rounded down to seconds)
   * restarts the timer; < 1000 (or 0) stops it; ≥ 301000 is rejected (6000). One timer per sub account.
   */
  async cancelOnDisconnect(params: { countdownTimeMs: number; subAccountId?: string }): Promise<GrvtObject> {
    return this.td('cancel_on_disconnect', {
      sub_account_id: this.sub(params.subAccountId),
      countdown_time: String(params.countdownTimeMs),
    });
  }

  // ─── Algo orders (CHASE) ───────────────────────────────────────────────

  /** POST /full/v1/create_algo_order — unsigned; GRVT places signed sub-orders (algo trading must be enabled). */
  async createAlgoOrder(order: Omit<GrvtAlgoOrder, 'sub_account_id'> & { sub_account_id?: string }): Promise<GrvtObject> {
    return this.td('create_algo_order', { order: { ...order, sub_account_id: this.sub(order.sub_account_id) } });
  }

  /** POST /full/v1/cancel_algo_order */
  async cancelAlgoOrder(params: { algoOrderId?: string; clientOrderId?: string; subAccountId?: string }): Promise<GrvtObject> {
    return this.td('cancel_algo_order', {
      sub_account_id: this.sub(params.subAccountId),
      algo_order_id: params.algoOrderId,
      client_order_id: params.clientOrderId,
    });
  }

  /** POST /full/v1/get_algo_order */
  async getAlgoOrder(params: { algoOrderId?: string; clientOrderId?: string; subAccountId?: string }): Promise<GrvtObject> {
    return this.td('get_algo_order', {
      sub_account_id: this.sub(params.subAccountId),
      algo_order_id: params.algoOrderId,
      client_order_id: params.clientOrderId,
    });
  }

  /** POST /full/v1/open_algo_orders — `type` is sent as a list (AlgoOrderType[]). */
  async getOpenAlgoOrders(
    params: GrvtKindFilter & { type?: string | string[]; triggerFilter?: 'WITH_TRIGGER' | 'WITHOUT_TRIGGER'; subAccountId?: string } = {},
  ): Promise<GrvtObject> {
    return this.td('open_algo_orders', {
      sub_account_id: this.sub(params.subAccountId),
      ...kindParams(params),
      type: toList(params.type),
      trigger_filter: params.triggerFilter,
    });
  }

  /** POST /full/v1/algo_order_history — paginated; `type` is sent as a list. */
  async getAlgoOrderHistory(params: GrvtTimeRange & { type?: string | string[]; subAccountId?: string } = {}): Promise<GrvtPage> {
    return this.td('algo_order_history', { sub_account_id: this.sub(params.subAccountId), type: toList(params.type), ...rangeParams(params) });
  }

  /** POST /full/v1/algo_sub_order_history */
  async getAlgoSubOrderHistory(params: { algoOrderId: string; subAccountId?: string }): Promise<GrvtObject> {
    return this.td('algo_sub_order_history', { sub_account_id: this.sub(params.subAccountId), algo_order_id: params.algoOrderId });
  }

  // ─── RFQ (stable-funding perps) ────────────────────────────────────────

  /** POST /full/v1/create_rfq — request quotes on a STABLE_PERP instrument; accept with an IOC order + metadata.rfq_id. */
  async createRfq(rfq: Omit<GrvtRfq, 'sub_account_id'> & { sub_account_id?: string }): Promise<GrvtObject> {
    return this.td('create_rfq', { rfq: { ...rfq, sub_account_id: this.sub(rfq.sub_account_id) } });
  }

  /** POST /full/v1/cancel_rfq */
  async cancelRfq(params: { rfqId: string; subAccountId?: string }): Promise<GrvtObject> {
    return this.td('cancel_rfq', { sub_account_id: this.sub(params.subAccountId), rfq_id: params.rfqId });
  }

  // ─── Execution history ─────────────────────────────────────────────────

  /** POST /full/v1/fill_history — paginated private fills. */
  async getFillHistory(params: GrvtHistoryParams = {}): Promise<GrvtPage> {
    return this.td('fill_history', { sub_account_id: this.sub(params.subAccountId), ...kindParams(params), ...rangeParams(params) });
  }

  /** POST /full/v1/funding_payment_history — paginated. */
  async getFundingPaymentHistory(params: GrvtHistoryParams & { instrument?: string } = {}): Promise<GrvtPage> {
    return this.td('funding_payment_history', {
      sub_account_id: this.sub(params.subAccountId),
      instrument: params.instrument,
      ...kindParams(params),
      ...rangeParams(params),
    });
  }

  /** POST /full/v1/interest_payment_history — paginated (multi-asset mode interest); `currency` is sent as a list. */
  async getInterestPaymentHistory(params: GrvtTimeRange & { currency?: string | string[]; subAccountId?: string } = {}): Promise<GrvtPage> {
    return this.td('interest_payment_history', { sub_account_id: this.sub(params.subAccountId), currency: toList(params.currency), ...rangeParams(params) });
  }

  /** POST /full/v1/builder_fill_history — fills routed through you as a builder. */
  async getBuilderFillHistory(params: GrvtTimeRange = {}): Promise<GrvtPage> {
    return this.td('builder_fill_history', rangeParams(params));
  }

  // ─── Positions / leverage / margin ─────────────────────────────────────

  /** POST /full/v1/positions */
  async getPositions(params: GrvtKindFilter & { subAccountId?: string } = {}): Promise<GrvtObject[]> {
    return this.td('positions', { sub_account_id: this.sub(params.subAccountId), ...kindParams(params) });
  }

  /** POST /full/v1/position_history — closed / liquidated / partially closed positions; status and margin_type are lists. */
  async getPositionHistory(params: GrvtPositionHistoryParams = {}): Promise<GrvtPage> {
    return this.td('position_history', {
      sub_account_id: this.sub(params.subAccountId),
      ...kindParams(params),
      ...rangeParams(params),
      status: toList(params.status),
      is_long: params.isLong,
      is_short: params.isShort,
      margin_type: toList(params.marginType),
    });
  }

  /**
   * POST /full/v1/set_position_config — margin type (CROSS/ISOLATED) and leverage of one instrument (signed).
   * This is the current leverage API (set_initial_leverage is deprecated).
   */
  async setPositionConfig(params: {
    instrument: string;
    marginType: GrvtPositionMarginType;
    leverage: string;
    subAccountId?: string;
    expiration?: string;
    nonce?: number;
  }): Promise<GrvtObject> {
    const req = {
      sub_account_id: this.sub(params.subAccountId),
      instrument: params.instrument,
      margin_type: params.marginType,
      leverage: params.leverage,
      signature: { expiration: params.expiration, nonce: params.nonce },
    };
    const meta = await this.getInstrumentMeta(params.instrument);
    return this.td('set_position_config', await this.signer().signPositionConfig(req, meta, { ttlMs: this.signatureTtlMs }));
  }

  /** POST /full/v1/add_position_margin — add (positive) or remove (negative) isolated margin, quote currency (signed). */
  async addPositionMargin(params: { instrument: string; amount: string; subAccountId?: string; expiration?: string; nonce?: number }): Promise<GrvtObject> {
    const req = {
      sub_account_id: this.sub(params.subAccountId),
      instrument: params.instrument,
      amount: params.amount,
      signature: { expiration: params.expiration, nonce: params.nonce },
    };
    const meta = await this.getInstrumentMeta(params.instrument);
    return this.td('add_position_margin', await this.signer().signAddPositionMargin(req, meta, { ttlMs: this.signatureTtlMs }));
  }

  /** POST /full/v1/get_position_margin_limits — how much isolated margin can be added/removed. */
  async getPositionMarginLimits(params: { instrument: string; subAccountId?: string }): Promise<GrvtObject> {
    return this.td('get_position_margin_limits', { sub_account_id: this.sub(params.subAccountId), instrument: params.instrument });
  }

  /** POST /full/v1/get_all_initial_leverage — leverage, min/max and margin type per instrument. */
  async getAllInitialLeverage(params: { subAccountId?: string } = {}): Promise<GrvtObject> {
    return this.td('get_all_initial_leverage', { sub_account_id: this.sub(params.subAccountId) });
  }

  /** POST /full/v1/set_initial_leverage — DEPRECATED by GRVT (use setPositionConfig). */
  async setInitialLeverage(params: { instrument: string; leverage: string; subAccountId?: string }): Promise<GrvtObject> {
    return this.td('set_initial_leverage', {
      sub_account_id: this.sub(params.subAccountId),
      instrument: params.instrument,
      leverage: params.leverage,
    });
  }

  // ─── Account ───────────────────────────────────────────────────────────

  /** POST /full/v1/account_summary — margin, equity, balances, positions of a trading (sub) account. */
  async getSubAccountSummary(params: { subAccountId?: string } = {}): Promise<GrvtObject> {
    return this.td('account_summary', { sub_account_id: this.sub(params.subAccountId) });
  }

  /** POST /full/v1/spot_account_summary — spot wallet of a trading account. */
  async getSpotAccountSummary(params: { subAccountId?: string } = {}): Promise<GrvtObject> {
    return this.td('spot_account_summary', { sub_account_id: this.sub(params.subAccountId) });
  }

  /** POST /full/v1/aggregated_account_summary — main account + all sub accounts. */
  async getAggregatedAccountSummary(): Promise<GrvtObject> {
    return this.td('aggregated_account_summary', {});
  }

  /** POST /full/v1/funding_account_summary — funding (main) account balances; `tier` carries the fee tier. */
  async getFundingAccountSummary(): Promise<GrvtObject> {
    return this.td('funding_account_summary', {});
  }

  /** POST /full/v1/get_sub_accounts — sub account ids accessible to the session. */
  async getSubAccounts(): Promise<GrvtObject> {
    return this.td('get_sub_accounts', {});
  }

  /** POST /full/v1/get_collateral_preference — per-currency collateral state of a (multi-asset mode) sub account. */
  async getCollateralPreference(params: { subAccountId?: string } = {}): Promise<GrvtObject> {
    return this.td('get_collateral_preference', { sub_account_id: this.sub(params.subAccountId) });
  }

  /** POST /full/v1/set_derisk_mm_ratio — derisk margin / maintenance margin ratio (signed). */
  async setDeriskMmRatio(params: { ratio: string; subAccountId?: string; expiration?: string; nonce?: number }): Promise<GrvtObject> {
    const req = {
      sub_account_id: this.sub(params.subAccountId),
      ratio: params.ratio,
      signature: { expiration: params.expiration, nonce: params.nonce },
    };
    return this.td('set_derisk_mm_ratio', await this.signer().signDeriskRatio(req, { ttlMs: this.signatureTtlMs }));
  }

  /** POST /full/v1/get_authorized_builders */
  async getAuthorizedBuilders(): Promise<GrvtObject> {
    return this.td('get_authorized_builders', {});
  }

  /** Build the unsigned edge builder-authorization request (resolves the main account when not given). */
  async prepareAuthorizeBuilder(params: {
    builderAccountId: string;
    maxFuturesFeeRate: string;
    maxSpotFeeRate: string;
    mainAccountId?: string;
    apiKeySigner?: string;
    apiKeyPermissions?: string;
    apiKeyLabel?: string;
  }): Promise<GrvtAuthorizeBuilderRequest> {
    const req: GrvtAuthorizeBuilderRequest = {
      main_account_id: (params.mainAccountId ?? (await this.getMainAccountId())).toLowerCase(),
      builder_account_id: params.builderAccountId.toLowerCase(),
      max_futures_fee_rate: params.maxFuturesFeeRate,
      max_spot_fee_rate: params.maxSpotFeeRate,
    };
    if (params.apiKeySigner || params.apiKeyPermissions) {
      if (!params.apiKeySigner || !params.apiKeyPermissions || !params.apiKeyLabel) {
        throw new ExchangeError('grvt', undefined, 'apiKeySigner, apiKeyPermissions and apiKeyLabel go together');
      }
      req.builder_api_key_signer = params.apiKeySigner.toLowerCase();
      req.builder_api_key_permissions = params.apiKeyPermissions;
      req.builder_api_key_label = params.apiKeyLabel;
    }
    return req;
  }

  /**
   * POST {edge}/auth/builder/authorize — authorize a builder's max fee rates (docs: Builders). Signed by an admin
   * wallet of the user's main account (`apiSecret`); no session needed. Authorize-only (AuthorizeBuilder) returns `{}`;
   * with `apiKeySigner` + `apiKeyPermissions` + `apiKeyLabel` (AddAccountSignerWithBuilder) it returns `{ api_key }`
   * — shown only once.
   */
  async authorizeBuilder(params: Parameters<GrvtClient['prepareAuthorizeBuilder']>[0]): Promise<GrvtObject> {
    const signed = await this.signer().signAuthorizeBuilder(await this.prepareAuthorizeBuilder(params));
    return this.send('POST', 'edge', EDGE.builderAuthorize, { body: signed, auth: false, unwrap: false });
  }

  // ─── Wallet ────────────────────────────────────────────────────────────

  /** Build an unsigned transfer request (resolves the main account when not given). */
  async prepareTransfer(input: GrvtTransferInput): Promise<GrvtTransferRequest> {
    const mainAccountId = input.fromAccountId && input.toAccountId ? undefined : await this.getMainAccountId();
    return buildTransferRequest(input, { mainAccountId, ttlMs: this.signatureTtlMs });
  }

  /**
   * POST /full/v1/transfer — between funding (sub "0") and trading sub accounts, or to an allowlisted
   * main account (signed). Wallet types (FUNDING/SPOT/FUTURES) select the TransferV2/V3 signature.
   */
  async transfer(input: GrvtTransferInput): Promise<GrvtObject> {
    return this.transferRaw(await this.prepareTransfer(input));
  }

  /** POST /full/v1/transfer with a wire request; signed here unless it already carries r/s. */
  async transferRaw(req: GrvtTransferRequest): Promise<GrvtObject> {
    const signed = req.signature?.r
      ? req
      : await this.signer().signTransfer(req, await this.getCurrencyMeta(req.currency), { ttlMs: this.signatureTtlMs });
    return this.td('transfer', signed);
  }

  /** POST /full/v1/transfer_history — paginated; `currency` is sent as a list. */
  async getTransferHistory(params: GrvtWalletHistoryParams & { txId?: string; transferTypes?: GrvtTransferType[] } = {}): Promise<GrvtPage> {
    return this.td('transfer_history', {
      currency: toList(params.currency) ?? [],
      ...rangeParams(params),
      tx_id: params.txId,
      main_account_id: params.mainAccountId,
      transfer_types: toList(params.transferTypes),
    });
  }

  /** POST /full/v1/deposit_history — paginated; `currency` is sent as a list. */
  async getDepositHistory(params: GrvtWalletHistoryParams = {}): Promise<GrvtPage> {
    return this.td('deposit_history', { currency: toList(params.currency) ?? [], ...rangeParams(params), main_account_id: params.mainAccountId });
  }

  /** Build an unsigned withdrawal request. */
  async prepareWithdrawal(input: GrvtWithdrawalInput): Promise<GrvtWithdrawalRequest> {
    const mainAccountId = input.fromAccountId ? undefined : await this.getMainAccountId();
    return buildWithdrawalRequest(input, { mainAccountId, ttlMs: this.signatureTtlMs });
  }

  /** POST /full/v1/withdrawal — L2 → Ethereum withdrawal from the funding account (signed). */
  async withdraw(input: GrvtWithdrawalInput): Promise<GrvtObject> {
    return this.withdrawRaw(await this.prepareWithdrawal(input));
  }

  async withdrawRaw(req: GrvtWithdrawalRequest): Promise<GrvtObject> {
    const signed = req.signature?.r
      ? req
      : await this.signer().signWithdrawal(req, await this.getCurrencyMeta(req.currency), { ttlMs: this.signatureTtlMs });
    return this.td('withdrawal', signed);
  }

  /** POST /full/v1/withdrawal_history — paginated; `currency` is sent as a list. */
  async getWithdrawalHistory(params: GrvtWalletHistoryParams = {}): Promise<GrvtPage> {
    return this.td('withdrawal_history', { currency: toList(params.currency) ?? [], ...rangeParams(params), main_account_id: params.mainAccountId });
  }

  /** POST /full/v1/withdrawal_fee — flat native-bridge (Ethereum) withdrawal fee, expressed in `currency`. */
  async getWithdrawalFee(currency: string): Promise<GrvtObject> {
    const meta = await this.getCurrencyMeta(currency);
    return this.td('withdrawal_fee', { token_currency: meta.id });
  }

  // ─── Edge: deposit addresses, bridge withdrawals to other chains ───────

  /** GET {edge}/api/v1/deposit/addresses — one deposit address per supported chain (session). */
  async getDepositAddresses(): Promise<GrvtObject> {
    return this.send('GET', 'edge', EDGE.depositAddresses, { auth: true, unwrap: false });
  }

  /** POST {edge}/api/v1/deposit/generate-address — create the address on a chain listed with an empty one. */
  async generateDepositAddress(chain: string): Promise<GrvtObject> {
    return this.send('POST', 'edge', EDGE.depositGenerateAddress, { body: { chain }, auth: true, unwrap: false });
  }

  /** GET {edge}/api/v1/bridge/withdrawal-info — routes per token and the bridge partner's funding_address. */
  async getBridgeWithdrawalInfo(): Promise<GrvtBridgeWithdrawalInfo> {
    return this.send('GET', 'edge', EDGE.bridgeWithdrawalInfo, { auth: true, unwrap: false });
  }

  /** POST {edge}/api/v1/bridge/withdrawal-quote — a quote; nothing moves. */
  async getBridgeWithdrawalQuote(req: GrvtBridgeQuoteRequest): Promise<GrvtBridgeQuote> {
    return this.send('POST', 'edge', EDGE.bridgeWithdrawalQuote, { body: req, auth: true, unwrap: false });
  }

  /**
   * The Transfer a bridge withdrawal signs: main account (sub 0) → bridge partner's funding_address (sub 0),
   * `pay_amount` of the quoted token (docs: Deposits and withdrawals, step 3).
   */
  async prepareBridgeTransfer(quote: Pick<GrvtBridgeQuote, 'pay_amount'>, fundingAddress: string, tokenIn = 'USDT'): Promise<GrvtTransferRequest> {
    return buildTransferRequest(
      {
        currency: tokenIn,
        amount: quote.pay_amount,
        fromSubAccountId: '0',
        toSubAccountId: '0',
        toAccountId: fundingAddress,
        fromAccountId: await this.getMainAccountId(),
      },
      { ttlMs: this.signatureTtlMs },
    );
  }

  /**
   * POST {edge}/api/v1/bridge/withdraw — send a quote with the signed Transfer before `expires_at` (202 SUBMITTED).
   * Safe to resend with the same signature after a timeout: a quote executes once.
   */
  async bridgeWithdraw(params: { quoteId: string; transfer: GrvtTransferRequest }): Promise<GrvtObject> {
    const signed = params.transfer.signature?.r
      ? params.transfer
      : await this.signer().signTransfer(params.transfer, await this.getCurrencyMeta(params.transfer.currency), { ttlMs: this.signatureTtlMs });
    return this.send('POST', 'edge', EDGE.bridgeWithdraw, { body: bridgeWithdrawBody(params.quoteId, signed.signature as GrvtSignature), auth: true, unwrap: false });
  }

  /** GET {edge}/api/v1/bridge/withdrawal-status?quote_id= — CREATED, SUBMITTED, SENDING, COMPLETED, REFUNDED, FAILED. */
  async getBridgeWithdrawalStatus(quoteId: string): Promise<GrvtObject> {
    return this.send('GET', 'edge', `${EDGE.bridgeWithdrawalStatus}?quote_id=${encodeURIComponent(quoteId)}`, { auth: true, unwrap: false });
  }

  // ─── Vaults (strategies) ───────────────────────────────────────────────

  /** POST /full/v1/vault_investor_summary — your holdings in one vault (or all). */
  async getVaultInvestorSummary(params: { vaultId?: string } = {}): Promise<GrvtObject> {
    return this.td('vault_investor_summary', { vault_id: params.vaultId });
  }

  /** POST /full/v1/vault_conversion_rate — the highest exchange_rate accepted now for a converting invest/redeem. */
  async getVaultConversionRate(params: { fromCurrency: string; toCurrency: string; fromNumTokens?: string }): Promise<GrvtObject> {
    return this.td('vault_conversion_rate', {
      from_currency: params.fromCurrency.toUpperCase(),
      to_currency: params.toCurrency.toUpperCase(),
      from_num_tokens: params.fromNumTokens,
    });
  }

  /** Unsigned vault_invest request (exchange rate 1 without conversion). */
  prepareVaultInvest(input: VaultInvestInput): GrvtVaultInvestRequest {
    return buildVaultInvestRequest(input, { ttlMs: this.signatureTtlMs });
  }

  /** POST /full/v2/vault_invest (VaultInvestV3; accountID = the session's main account). */
  async vaultInvest(input: VaultInvestInput | GrvtVaultInvestRequest): Promise<GrvtObject> {
    const req = 'vault_id' in input ? input : this.prepareVaultInvest(input);
    const signed = req.signature?.r
      ? req
      : await this.signer().signVaultInvest(req, await this.currencyMetas([req.from_currency, req.to_currency]), await this.getMainAccountId(), {
          ttlMs: this.signatureTtlMs,
        });
    return this.td('vault_invest', signed, 2);
  }

  /** Unsigned vault_redeem request. */
  prepareVaultRedeem(input: VaultRedeemInput): GrvtVaultRedeemRequest {
    return buildVaultRedeemRequest(input, { ttlMs: this.signatureTtlMs });
  }

  /** POST /full/v2/vault_redeem (VaultRedeemV3) — joins the vault's redemption queue. */
  async vaultRedeem(input: VaultRedeemInput | GrvtVaultRedeemRequest): Promise<GrvtObject> {
    const req = 'vault_id' in input ? input : this.prepareVaultRedeem(input);
    const signed = req.signature?.r
      ? req
      : await this.signer().signVaultRedeem(req, await this.currencyMetas([req.from_currency, req.to_currency]), await this.getMainAccountId(), {
          ttlMs: this.signatureTtlMs,
        });
    return this.td('vault_redeem', signed, 2);
  }

  /** POST /full/v1/vault_redeem_cancel — cancel your pending redemption. */
  async vaultRedeemCancel(params: { vaultId: string }): Promise<GrvtObject> {
    return this.td('vault_redeem_cancel', { vault_id: params.vaultId });
  }

  /** POST /full/v1/vault_manager_investor_history — managers only (others get 1001). */
  async getVaultManagerInvestorHistory(params: { vaultId: string; onlyOwnInvestments?: boolean; startTime?: string | number; endTime?: string | number }): Promise<GrvtObject> {
    return this.td('vault_manager_investor_history', {
      vault_id: params.vaultId,
      only_own_investments: !!params.onlyOwnInvestments,
      start_time: toNanos(params.startTime),
      end_time: toNanos(params.endTime),
    });
  }

  /** POST /full/v1/vault_view_redemption_queue — managers only, highest priority first. */
  async getVaultRedemptionQueue(params: { vaultId: string }): Promise<GrvtObject> {
    return this.td('vault_view_redemption_queue', { vault_id: params.vaultId });
  }

  /** POST /full/v1/vault_burn_tokens (VaultBurnLpToken) — managers only. */
  async vaultBurnTokens(input: { vaultId: string; shares: string; currency: string } | GrvtVaultBurnRequest): Promise<GrvtObject> {
    const req = 'vault_id' in input ? input : buildVaultBurnRequest(input, { ttlMs: this.signatureTtlMs });
    const signed = req.signature?.r ? req : await this.signer().signVaultBurn(req, await this.getMainAccountId(), { ttlMs: this.signatureTtlMs });
    return this.td('vault_burn_tokens', signed);
  }

  // ─── Metadata (cached) ─────────────────────────────────────────────────

  /** Instrument hash, decimals and limits (cached; hash falls back to `INSTRUMENT_HASH_FALLBACK` when missing). */
  async getInstrumentMeta(instrument: string): Promise<InstrumentMeta> {
    const cached = this.instrumentCache.get(instrument);
    if (cached) return cached;
    const inst = await this.getInstrument(instrument);
    const hash = inst?.instrument_hash || INSTRUMENT_HASH_FALLBACK[instrument];
    if (!inst || !hash || inst.base_decimals === undefined) {
      throw new ExchangeError('grvt', undefined, `no instrument metadata for ${instrument}`, inst);
    }
    const meta: InstrumentMeta = {
      instrument,
      instrument_hash: hash,
      base_decimals: Number(inst.base_decimals),
      quote_decimals: inst.quote_decimals === undefined ? undefined : Number(inst.quote_decimals),
      tick_size: inst.tick_size,
      min_size: inst.min_size,
      min_notional: inst.min_notional,
    };
    this.instrumentCache.set(instrument, meta);
    return meta;
  }

  /** Currency id + balance decimals (cached after one /currency call). */
  async getCurrencyMeta(symbol: string): Promise<CurrencyMeta> {
    if (!this.currencyCache) {
      const list = await this.getCurrencies();
      this.currencyCache = new Map(
        (list ?? []).map((c) => [c.symbol, { id: Number(c.id), symbol: c.symbol, balance_decimals: Number(c.balance_decimals) }]),
      );
    }
    const meta = this.currencyCache.get(symbol.toUpperCase()) ?? this.currencyCache.get(symbol);
    if (!meta) throw new ExchangeError('grvt', undefined, `unknown currency ${symbol}`);
    return meta;
  }

  async instrumentMetas(names: string[]): Promise<Record<string, InstrumentMeta>> {
    const out: Record<string, InstrumentMeta> = {};
    for (const n of [...new Set(names)]) out[n] = await this.getInstrumentMeta(n);
    return out;
  }

  private async currencyMetas(symbols: string[]): Promise<Record<string, CurrencyMeta>> {
    const out: Record<string, CurrencyMeta> = {};
    for (const s of [...new Set(symbols)]) out[s] = await this.getCurrencyMeta(s);
    return out;
  }

  // ─── WebSocket ─────────────────────────────────────────────────────────

  /**
   * Open a WebSocket on the market-data or trading gateway. Trading sockets log in first and send the
   * session cookie + X-Grvt-Account-Id on the upgrade (the only place a socket authenticates).
   */
  async openStream(gateway: 'market-data' | 'trades' = 'market-data'): Promise<GrvtWsClient> {
    if (gateway === 'market-data') {
      const ws = new GrvtWsClient({ url: this.env.marketDataWsUrl });
      await ws.connect();
      return ws;
    }
    const ws = new GrvtWsClient({ url: this.env.tradesWsUrl, headers: sessionHeaders(await this.ensureSession()) });
    await ws.connect();
    return ws;
  }

  // ─── Raw ───────────────────────────────────────────────────────────────

  /**
   * Any documented route: `request('/full/v1/ticker', {...})`, `request('/api/v1/referral/epochs', undefined, { method: 'GET' })`.
   * The gateway is inferred from the route unless given; `auth` attaches the session (default for trading and
   * edge `/api/…` routes).
   */
  async request(
    path: string,
    body: unknown = {},
    opts: { gateway?: GrvtGateway; auth?: boolean; method?: 'GET' | 'POST' } = {},
  ): Promise<unknown> {
    const p = normalizePath(path);
    if (p === '/time') return this.getServerTime();
    const gateway = opts.gateway ?? inferGateway(p);
    const method = opts.method ?? 'POST';
    const auth = opts.auth ?? (gateway === 'td' || (gateway === 'edge' && p.startsWith('/api/')));
    return this.send(method, gateway, p, { body: method === 'GET' ? undefined : body, auth, unwrap: gateway !== 'edge' });
  }

  /** Whether `request(path)` would only read (used by the CLI's dry-run gate). */
  static isReadRoute(path: string, method = 'POST'): boolean {
    return isReadRoute(path, method);
  }

  /** The signer built from `apiSecret`. */
  signer(): GrvtSigner {
    if (!this.signerInstance) {
      if (!this.creds.apiSecret) throw new ExchangeError('grvt', undefined, 'apiSecret (signing key) is required to sign');
      this.signerInstance = new GrvtSigner(this.creds.apiSecret, this.env.chainId);
    }
    return this.signerInstance;
  }

  // ─── Transport ─────────────────────────────────────────────────────────

  private md<T>(route: string, body: unknown): Promise<T> {
    return this.send<T>('POST', 'md', `/full/v1/${route}`, { body, auth: false });
  }

  private td<T>(route: string, body: unknown, version = 1): Promise<T> {
    return this.send<T>('POST', 'td', `/full/v${version}/${route}`, { body, auth: true });
  }

  private baseUrl(gateway: GrvtGateway): string {
    return gateway === 'md' ? this.env.marketDataUrl : gateway === 'td' ? this.env.tradesUrl : this.env.edgeUrl;
  }

  private async send<T>(
    method: HttpMethod,
    gateway: GrvtGateway,
    path: string,
    o: { body?: unknown; auth: boolean; unwrap?: boolean; retried?: boolean },
  ): Promise<T> {
    const headers = o.auth ? sessionHeaders(await this.ensureSession()) : {};
    try {
      const res = await requestRaw(`${this.baseUrl(gateway)}${path}`, {
        method,
        body: method === 'GET' ? undefined : (o.body ?? {}),
        headers,
        timeoutMs: this.opts.timeoutMs,
      });
      this.noteRateLimit(res.headers);
      return o.unwrap === false ? (res.data as T) : unwrapResult<T>(res.data);
    } catch (err) {
      if (err instanceof HttpError) this.noteRateLimit(err.headers);
      // An expired / revoked session is rejected before processing (401, code 1000): log in once more.
      if (o.auth && !o.retried && err instanceof HttpError && err.status === 401) {
        await this.logout();
        return this.send<T>(method, gateway, path, { ...o, retried: true });
      }
      throw toExchangeError(err);
    }
  }

  private noteRateLimit(h: Headers | undefined): void {
    const limit = h?.get('x-ratelimit-limit');
    const remaining = h?.get('x-ratelimit-remaining');
    if (limit == null && remaining == null) return;
    this.lastRateLimit = {
      limit: limit == null ? undefined : Number(limit),
      remaining: remaining == null ? undefined : Number(remaining),
    };
  }

  private sub(override?: string): string {
    const id = override ?? this.subAccountId;
    if (!id) throw new ExchangeError('grvt', undefined, 'subAccountId is required (trading account id)');
    return String(id);
  }

  private storeKey(): string | undefined {
    if (this.loginMethod === 'wallet') return this.creds.apiSecret ? sessionKey(this.env.name, `wallet:${this.signer().address}`) : undefined;
    return this.creds.apiKey ? sessionKey(this.env.name, this.creds.apiKey) : undefined;
  }

  private async doLogin(): Promise<GrvtSession> {
    const apiKey = this.creds.apiKey;
    if (!apiKey) throw new ExchangeError('grvt', undefined, 'apiKey is required for private endpoints');
    // `rm=true` (remember me) is sent with the login; never the current gravity cookie
    // (docs: a login carrying it replaces that session).
    return this.finishLogin(EDGE.apiKeyLogin, { api_key: apiKey }, { Cookie: 'rm=true;' }, 'API key');
  }

  /** WalletLogin: signer = address, expiration ≤ 5 min ahead of server time, (address, nonce) single use. */
  private async doWalletLogin(): Promise<GrvtSession> {
    const signer = this.signer();
    let nowMs = Date.now();
    try {
      nowMs = Number((await this.getServerTime()).server_time) || nowMs;
    } catch {
      /* fall back to the local clock */
    }
    const body = await signer.signWalletLogin({
      address: signer.address,
      signature: { expiration: expirationIn(WALLET_LOGIN_TTL_MS, nowMs), nonce: randomNonce() },
    });
    return this.finishLogin(EDGE.walletLogin, body, {}, 'wallet');
  }

  private async finishLogin(path: string, body: unknown, headers: Record<string, string>, label: string): Promise<GrvtSession> {
    let res;
    try {
      res = await requestRaw<{ funding_account_address?: string; sub_account_id?: string | number } | string | null>(`${this.env.edgeUrl}${path}`, {
        method: 'POST',
        body,
        headers,
        timeoutMs: this.opts.timeoutMs,
      });
    } catch (err) {
      if (err instanceof HttpError) {
        throw new ExchangeError('grvt', err.status, `${label} login failed: ${edgeMessage(err.body) ?? 'login failed'}`, err.body, err.status);
      }
      throw err;
    }
    const setCookies =
      typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : (res.headers.get('set-cookie') ?? '').split(/,(?=\s*\w+=)/);
    const now = Date.now();
    const { cookie, expiresAt } = parseSessionCookie(setCookies, now);
    if (!cookie) throw new ExchangeError('grvt', undefined, `${label} login returned no gravity cookie`, res.data);
    const data = res.data && typeof res.data === 'object' ? res.data : undefined;
    const sub = data?.sub_account_id;
    const session: GrvtSession = {
      cookie,
      accountId: res.headers.get(ACCOUNT_ID_HEADER)?.trim() || undefined,
      fundingAccountAddress: data?.funding_account_address || undefined,
      subAccountId: sub !== undefined && sub !== null && String(sub) !== '0' && String(sub) !== '' ? String(sub) : undefined,
      issuedAt: now,
      expiresAt: expiresAt !== undefined && expiresAt > now ? expiresAt : now + SESSION_DEFAULT_LIFETIME_MS,
    };
    this.session = session;
    const key = this.storeKey();
    if (this.opts.sessionStore && key) await this.opts.sessionStore.save(key, session);
    return session;
  }
}

/** Bridge withdraw body: `chain_id` is a number there, unlike other signed requests (docs: Deposits and withdrawals). */
export function bridgeWithdrawBody(quoteId: string, sig: GrvtSignature) {
  return {
    quote_id: quoteId,
    signature: {
      signer: sig.signer,
      r: sig.r,
      s: sig.s,
      v: sig.v,
      expiration: sig.expiration,
      nonce: sig.nonce,
      ...(sig.chain_id !== undefined && sig.chain_id !== '' ? { chain_id: Number(sig.chain_id) } : {}),
    },
  };
}

/** Human message of an edge error body: `{status:"failure",error}`, `{code,message}`, `{status,message}` or plain text. */
function edgeMessage(body: unknown): string | undefined {
  if (typeof body === 'string') return body.trim() || undefined;
  if (body && typeof body === 'object') {
    const b = body as { error?: unknown; message?: unknown };
    if (typeof b.error === 'string') return b.error;
    if (typeof b.message === 'string') return b.message;
  }
  return undefined;
}

/**
 * HttpError → ExchangeError (status kept):
 *   gateway `{ code: 1004, message, status }` → code 1004 · edge `{ code: "err_…", message, params }` → code "err_…" ·
 *   edge `{ status: 401, message }` / `{ status: "failure", error }` / plain text → code = HTTP status.
 * Anything else is returned unchanged.
 */
export function toExchangeError(err: unknown): unknown {
  if (err instanceof HttpError) {
    const b = err.body as { code?: number | string; message?: string } | null;
    if (b && typeof b === 'object' && b.code !== undefined) {
      return new ExchangeError('grvt', b.code, `${b.message ?? 'request failed'} (HTTP ${err.status})`, b, err.status);
    }
    const msg = edgeMessage(err.body);
    if (msg) return new ExchangeError('grvt', err.status, `${msg} (HTTP ${err.status})`, err.body, err.status);
  }
  return err;
}

/** Re-exported for callers that build timestamps themselves. */
export { toNanos };
export type { GrvtFundingAggType };
