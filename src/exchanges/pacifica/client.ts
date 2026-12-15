import { namedCode } from '../../core/codes';
import { buildQuery, compact, HttpError, requestRaw, type QueryParams } from '../../core/http';
import { ExchangeError, MissingCredentialsError } from '../../core/errors';
import {
  CANDLE_MAX_BARS,
  DEFAULT_EXPIRY_WINDOW,
  INTERVAL_MS,
  isSpotSymbol,
  normalizeApiPath,
  PACIFICA_REST_URLS,
  PACIFICA_SOLANA_RPC_URLS,
  type PacificaCandleInterval,
  type PacificaEnv,
  type PacificaStrategyType,
} from './constants';
import * as R from './requests';
import type * as T from './types';
import { createKeypairSigner, signPayload, type PacificaSigner } from './signing';
import { hideFromInspection } from '../../core/inspect';
import {
  computeUnitPriceInstruction,
  depositAccounts,
  depositInstruction,
  mintTestUsdcInstruction,
  onchainConfig,
  signAndSend,
  usdcToBaseUnits,
  type Instruction,
  type PacificaOnchainConfig,
  type SendTransactionResult,
} from './solana';

/**
 * Pacifica REST client (Solana perpetuals + spot DEX).
 * Docs: https://docs.pacifica.fi/api-documentation/api
 *
 * - GET endpoints are unauthenticated; account-scoped reads take an `account` address.
 * - Every POST is signed with Ed25519 over a key-sorted compact JSON message (see ./signing.ts).
 *   Sign with the account key, or with a bound agent wallet (`agentPrivateKey`), which adds
 *   `agent_wallet` to the body. Agent wallets cannot bind agents, create subaccounts, manage 2FA
 *   or sign on-chain deposits.
 * - Responses are `{ success, data, error, code }`; `data` is returned. Paginated endpoints also
 *   carry `next_cursor`/`has_more` (and snapshots `last_order_id`) next to `data`, so those return
 *   `{ data, next_cursor, has_more, … }`. Failures (`success: false`, 4xx/5xx JSON) throw
 *   `ExchangeError(code = error_id ?? code)`.
 */

export interface PacificaCredentials {
  /** Account the requests act on (main or subaccount address). Derived from `privateKey` when omitted. */
  account?: string;
  /** Base58 secret key of the account (Solana 64-byte secret, 32-byte seed, or JSON byte array). */
  privateKey?: string;
  /** Base58 secret key of an agent wallet bound to `account` (signs instead of `privateKey`). */
  agentPrivateKey?: string;
  /** Custom signer (HSM/remote). Set `agentWallet` when it is an agent key. */
  signer?: PacificaSigner;
  agentWallet?: string;
  /** API config key, sent as `PF-API-KEY` (higher rate limits; required for account_liquidations). */
  apiKey?: string;
}

export interface PacificaClientOptions {
  env?: PacificaEnv;
  /** Overrides the REST base URL (…/api/v1). */
  baseUrl?: string;
  /** Signature expiry window in ms (default 30 000). */
  expiryWindow?: number;
  /** A builder code of the caller's own, attached to eligible order creations when a call doesn't set `builderCode`. None is attached without it (or with `none`, `off`, `false`, `0`, `-`: see `namedCode`). */
  builderCode?: string;
  /** Per-order builder fee rate sent with that code when a call names neither. */
  builderFeeRate?: string;
  /** Solana JSON-RPC used by on-chain deposits. */
  solanaRpcUrl?: string;
  timeoutMs?: number;
  /** Clock override (tests). */
  now?: () => number;
}

export interface PacificaRateLimit {
  /** Remaining credits ×10 (`r`). */
  remaining?: number;
  /** Seconds until refresh (`t`). */
  resetSeconds?: number;
  /** Quota ×10 per window (`q`). */
  quota?: number;
  /** Window seconds (`w`). */
  window?: number;
}

export interface PacificaPage {
  limit?: number;
  cursor?: string;
}

interface SigningContext {
  signer: PacificaSigner;
  account: string;
  agentWallet?: string;
}

type Query = Record<string, string | number | boolean | undefined | null>;

export class PacificaClient {
  readonly env: PacificaEnv;
  readonly baseUrl: string;
  /** Rate-limit info from the last REST response headers (`ratelimit`, `ratelimit-policy`). */
  lastRateLimit?: PacificaRateLimit;
  private ctx?: SigningContext;
  private mainSignerCache?: PacificaSigner;

  constructor(
    private readonly creds: PacificaCredentials = {},
    private readonly opts: PacificaClientOptions = {},
  ) {
    hideFromInspection(this, 'creds', 'ctx', 'mainSignerCache'); // not listed by console.log / JSON.stringify
    this.env = opts.env ?? 'mainnet';
    this.baseUrl = (opts.baseUrl ?? PACIFICA_REST_URLS[this.env]).replace(/\/+$/, '');
  }

  /** Account used for account-scoped reads and as `account` in signed requests. */
  get account(): string | undefined {
    if (this.creds.account) return this.creds.account;
    if (this.creds.privateKey) return this.mainSigner().publicKey;
    if (this.creds.signer && !this.creds.agentWallet) return this.creds.signer.publicKey;
    return undefined;
  }

  /** Public key of the agent wallet that signs, when one is configured. */
  get agentWallet(): string | undefined {
    if (this.creds.signer) return this.creds.agentWallet;
    return this.creds.agentPrivateKey ? this.signingContext().agentWallet : undefined;
  }

  // ─── Markets (public) ───────────────────────────────────────────────

  /** GET /info — market specs (tick/lot size, leverage, min/max order USD, funding, instrument type). */
  async getMarketInfo() {
    return this.get<T.PacificaMarket[]>('/info');
  }

  /** GET /info/prices — mark/mid/oracle, funding, OI, 24h volume for every market. */
  async getPrices() {
    return this.get<T.PacificaPrice[]>('/info/prices');
  }

  /** GET /kline — candles; `limit` is capped at 4000 (a wider range returns HTTP 400). */
  async getCandles(p: { symbol: string; interval: PacificaCandleInterval; startTime: number; endTime?: number; limit?: number }) {
    return this.get<T.PacificaCandle[]>('/kline', candleQuery(p));
  }

  /** GET /kline/mark — mark-price candles (volume always "0"). */
  async getMarkPriceCandles(p: { symbol: string; interval: PacificaCandleInterval; startTime: number; endTime?: number; limit?: number }) {
    return this.get<T.PacificaCandle[]>('/kline/mark', candleQuery(p));
  }

  /**
   * Up to `maxBars` candles ending at `endTime`, walking back in windows of < 4000 bars (the API has no
   * cursor). Deduped by open time, ascending.
   */
  async getCandlesPaginated(p: {
    symbol: string;
    interval: PacificaCandleInterval;
    startTime: number;
    endTime?: number;
    maxBars: number;
    mark?: boolean;
  }): Promise<T.PacificaCandle[]> {
    const intervalMs = INTERVAL_MS[p.interval];
    if (!intervalMs) throw new Error(`Unknown interval ${p.interval}`);
    const span = (CANDLE_MAX_BARS - 1) * intervalMs;
    const byOpen = new Map<number, T.PacificaCandle>();
    let windowEnd = p.endTime ?? this.now();
    while (byOpen.size < p.maxBars && windowEnd > p.startTime) {
      const windowStart = Math.max(p.startTime, windowEnd - span);
      const q = { symbol: p.symbol, interval: p.interval, startTime: windowStart, endTime: windowEnd, limit: CANDLE_MAX_BARS };
      const batch = (p.mark ? await this.getMarkPriceCandles(q) : await this.getCandles(q)) ?? [];
      if (batch.length === 0) break;
      let oldest = windowEnd;
      for (const c of batch) {
        byOpen.set(c.t, c);
        if (c.t < oldest) oldest = c.t;
      }
      const next = oldest - 1;
      if (next >= windowEnd) break;
      windowEnd = next;
    }
    const sorted = [...byOpen.values()].sort((a, b) => a.t - b.t);
    return sorted.length > p.maxBars ? sorted.slice(sorted.length - p.maxBars) : sorted;
  }

  /** GET /book — top 10 levels per side; `aggLevel` ∈ 1,2,5,10,100,1000. */
  async getOrderbook(p: { symbol: string; aggLevel?: number }) {
    return this.get<T.PacificaOrderbook>('/book', { symbol: p.symbol, agg_level: p.aggLevel });
  }

  /** GET /trades — recent trades (all markets when `symbol` is omitted). Returns `{ data, last_order_id }`. */
  async getRecentTrades(symbol?: string) {
    return this.get<T.PacificaSnapshot<T.PacificaPublicTrade>>('/trades', { symbol });
  }

  /** GET /funding_rate/history — settled funding (default 200, max 4000 per page). */
  async getFundingRateHistory(p: { symbol: string } & PacificaPage) {
    return this.get<T.PacificaCursorPage<T.PacificaFundingRate>>('/funding_rate/history', { symbol: p.symbol, limit: p.limit, cursor: p.cursor });
  }

  /** GET /info/fees — fee tiers. */
  async getFeeLevels() {
    return this.get('/info/fees');
  }

  /** GET /loan_pool — unified-margin loan pool utilization and rates. */
  async getLoanPool() {
    return this.get('/loan_pool');
  }

  /** GET /kline/sparklines — compact close series (official MCP server; not in the REST docs). */
  async getSparklines(p: { symbols?: string[]; interval?: PacificaCandleInterval; points?: number } = {}) {
    return this.get('/kline/sparklines', { symbols: p.symbols?.join(','), interval: p.interval, points: p.points });
  }

  /** GET /funding_rate/aggregated — funding across venues (official MCP server; not in the REST docs). */
  async getAggregatedFundingRates() {
    return this.get('/funding_rate/aggregated');
  }

  /** GET /spot_assets — spot collateral assets. */
  async getSpotAssets(p: { includeInactive?: boolean; collateralEnabledOnly?: boolean } = {}) {
    return this.get('/spot_assets', { include_inactive: p.includeInactive, collateral_enabled_only: p.collateralEnabledOnly });
  }

  /** GET /spot_assets/bridge/info — bridge parameters (min deposit, withdrawal fee, mint) for all assets. */
  async getBridgeInfo() {
    return this.get('/spot_assets/bridge/info');
  }

  /** GET /spot_assets/bridge/parameters/{symbol} */
  async getBridgeParameters(symbol: string) {
    return this.get(`/spot_assets/bridge/parameters/${encodeURIComponent(symbol)}`);
  }

  /** GET /lake/list — all vaults; `account` adds `user_share`. */
  async listVaults(account?: string) {
    return this.get('/lake/list', { account });
  }

  // ─── Account reads (public GETs keyed by address) ───────────────────

  /** GET /account — balance, equity, margin, fee tier, spot balances. `full` adds Print equity fields. */
  async getAccountInfo(p: { account?: string; full?: boolean } = {}) {
    return this.get<T.PacificaAccountInfo>('/account', { account: this.acct(p.account), full: p.full });
  }

  /** GET /account/settings — non-default margin/leverage, privacy mode, spot settings, auto-lend. */
  async getAccountSettings(account?: string) {
    return this.get<T.PacificaAccountSettings>('/account/settings', { account: this.acct(account) });
  }

  /** GET /positions — open positions (+ `last_order_id`). */
  async getPositions(account?: string) {
    return this.get<T.PacificaSnapshot<T.PacificaPosition>>('/positions', { account: this.acct(account) });
  }

  /**
   * GET /trades/history — fills (cursor-paginated). `account` is optional in the docs: with only
   * `builderCode` it lists every trade carrying that builder code.
   */
  async getTradeHistory(
    p: { account?: string; symbol?: string; builderCode?: string; startTime?: number; endTime?: number } & PacificaPage = {},
  ) {
    return this.get<T.PacificaCursorPage<T.PacificaFill>>('/trades/history', {
      account: p.builderCode ? (p.account ?? this.account) : this.acct(p.account),
      symbol: p.symbol,
      builder_code: p.builderCode,
      start_time: p.startTime,
      end_time: p.endTime,
      limit: p.limit,
      cursor: p.cursor,
    });
  }

  /** GET /funding/history — funding payments (cursor-paginated). */
  async getFundingHistory(p: { account?: string } & PacificaPage = {}) {
    return this.get<T.PacificaCursorPage<T.PacificaFundingPayment>>('/funding/history', { account: this.acct(p.account), limit: p.limit, cursor: p.cursor });
  }

  /** GET /portfolio — equity and PnL over time. */
  async getPortfolio(
    p: { account?: string; timeRange: '1d' | '7d' | '14d' | '30d' | 'all'; startTime?: number; endTime?: number } & PacificaPage,
  ) {
    return this.get('/portfolio', {
      account: this.acct(p.account),
      time_range: p.timeRange,
      start_time: p.startTime,
      end_time: p.endTime,
      limit: p.limit,
      cursor: p.cursor,
    });
  }

  /** GET /account/balance/history — deposits, withdrawals, transfers, payouts (`includeTrades` adds trades). */
  async getBalanceHistory(p: { account?: string; includeTrades?: boolean } & PacificaPage = {}) {
    return this.get('/account/balance/history', {
      account: this.acct(p.account),
      limit: p.limit,
      cursor: p.cursor,
      include_trades: p.includeTrades,
    });
  }

  /** GET /account/loan — unified-margin loan and collateral info. */
  async getAccountLoan(account?: string) {
    return this.get('/account/loan', { account: this.acct(account) });
  }

  /** GET /account/deposit/history (official MCP server). */
  async getDepositHistory(p: { account?: string } & PacificaPage = {}) {
    return this.get('/account/deposit/history', { account: this.acct(p.account), limit: p.limit, cursor: p.cursor });
  }

  /** GET /account/withdraw/history (official MCP server). */
  async getWithdrawalHistory(p: { account?: string } & PacificaPage = {}) {
    return this.get('/account/withdraw/history', { account: this.acct(p.account), limit: p.limit, cursor: p.cursor });
  }

  /** GET /account/withdraw/pending — withdrawals not yet batched (official MCP server). */
  async getPendingWithdrawals(account?: string) {
    return this.get('/account/withdraw/pending', { account: this.acct(account) });
  }

  /** GET /account/payout/history (official MCP server). */
  async getPayoutHistory(p: { account?: string } & PacificaPage = {}) {
    return this.get('/account/payout/history', { account: this.acct(p.account), limit: p.limit, cursor: p.cursor });
  }

  /** GET /account/activity/daily — points/fees/volume per day (MCP server; mainnet may answer 403). */
  async getDailyActivity(p: { account?: string; startTime: number; endTime: number }) {
    return this.get('/account/activity/daily', { account: this.acct(p.account), start_time: p.startTime, end_time: p.endTime });
  }

  /** GET /position_liquidation_prices (official MCP server; query key is `address`). */
  async getPositionLiquidationPrices(
    p: { account?: string; symbol?: string; isIsolated?: boolean; minLiqPrice?: string; maxLiqPrice?: string; limit?: number } = {},
  ) {
    return this.get('/position_liquidation_prices', {
      address: this.acct(p.account),
      symbol: p.symbol,
      is_isolated: p.isIsolated,
      min_liq_price: p.minLiqPrice,
      max_liq_price: p.maxLiqPrice,
      limit: p.limit,
    });
  }

  /** GET /account/spot_balance/history */
  async getSpotBalanceHistory(p: { account?: string; symbol?: string } & PacificaPage = {}) {
    return this.get('/account/spot_balance/history', {
      account: this.acct(p.account),
      symbol: p.symbol,
      limit: p.limit,
      cursor: p.cursor,
    });
  }

  /** GET /account/spot_asset/withdraw/pending */
  async getPendingSpotWithdrawals(account?: string) {
    return this.get('/account/spot_asset/withdraw/pending', { account: this.acct(account) });
  }

  /** GET /account/spot_asset/deposit/history */
  async getSpotDepositHistory(p: { account?: string } & PacificaPage = {}) {
    return this.get('/account/spot_asset/deposit/history', { account: this.acct(p.account), limit: p.limit, cursor: p.cursor });
  }

  /** GET /account/spot_asset/withdraw/history */
  async getSpotWithdrawalHistory(p: { account?: string } & PacificaPage = {}) {
    return this.get('/account/spot_asset/withdraw/history', { account: this.acct(p.account), limit: p.limit, cursor: p.cursor });
  }

  /** GET /account/builder_codes/approvals — builder codes the account approved. */
  async getBuilderCodeApprovals(account?: string) {
    return this.get('/account/builder_codes/approvals', { account: this.acct(account) });
  }

  // ─── Builder-code owner reads (docs Builder Program → "Useful Endpoints") ─

  /** GET /builder/overview — specifications of the builder codes `account` owns (`[]` when none). */
  async getBuilderOverview(account?: string) {
    return this.get('/builder/overview', { account: this.acct(account) });
  }

  /** GET /builder/trades — trades carrying a builder code, with the builder fee (cursor-paginated). */
  async getBuilderTrades(p: { builderCode: string } & PacificaPage) {
    return this.get('/builder/trades', { builder_code: p.builderCode, limit: p.limit, cursor: p.cursor });
  }

  /** GET /leaderboard/builder_code — users of a builder code by volume and builder fees. */
  async getBuilderCodeLeaderboard(builderCode: string) {
    return this.get('/leaderboard/builder_code', { builder_code: builderCode });
  }

  // ─── Order reads ────────────────────────────────────────────────────

  /** GET /orders — open orders incl. stop orders (+ `last_order_id`). */
  async getOpenOrders(account?: string) {
    return this.get<T.PacificaSnapshot<T.PacificaOpenOrder>>('/orders', { account: this.acct(account) });
  }

  /** GET /orders/history — summarized order history (cursor-paginated). */
  async getOrderHistory(p: { account?: string } & PacificaPage = {}) {
    return this.get<T.PacificaCursorPage<T.PacificaOrderHistoryItem>>('/orders/history', { account: this.acct(p.account), limit: p.limit, cursor: p.cursor });
  }

  /** GET /orders/history_by_id — every event of one order. */
  async getOrderHistoryById(orderId: number) {
    return this.get<T.PacificaOrderEvent[]>('/orders/history_by_id', { order_id: orderId });
  }

  /** GET /orders/history/records — orders + finished strategies, newest first (max 100). */
  async getOrderHistoryRecords(p: { account?: string } & PacificaPage = {}) {
    return this.get('/orders/history/records', { account: this.acct(p.account), limit: p.limit, cursor: p.cursor });
  }

  /** GET /orders/twap — open TWAP orders. */
  async getOpenTwapOrders(account?: string) {
    return this.get('/orders/twap', { account: this.acct(account) });
  }

  /** GET /orders/twap/history */
  async getTwapOrderHistory(p: { account?: string } & PacificaPage = {}) {
    return this.get('/orders/twap/history', { account: this.acct(p.account), limit: p.limit, cursor: p.cursor });
  }

  /** GET /orders/twap/history_by_id */
  async getTwapOrderHistoryById(orderId: number) {
    return this.get('/orders/twap/history_by_id', { order_id: orderId });
  }

  /** GET /twaps — running TWAP orders and TWAP strategies. */
  async getTwapRecords(p: { account?: string } & PacificaPage = {}) {
    return this.get('/twaps', { account: this.acct(p.account), limit: p.limit, cursor: p.cursor });
  }

  /** GET /twaps/history — finished TWAP orders and strategies. */
  async getTwapRecordHistory(p: { account?: string } & PacificaPage = {}) {
    return this.get('/twaps/history', { account: this.acct(p.account), limit: p.limit, cursor: p.cursor });
  }

  /** GET /order_strategies — pending/open/paused strategies (offset-paginated). */
  async getOpenOrderStrategies(p: { account?: string; type?: PacificaStrategyType; limit?: number; offset?: number } = {}) {
    return this.get('/order_strategies', { account: this.acct(p.account), type: p.type, limit: p.limit, offset: p.offset });
  }

  /** GET /order_strategies/history — finished strategies. */
  async getOrderStrategyHistory(p: { account?: string; type?: PacificaStrategyType; limit?: number; offset?: number } = {}) {
    return this.get('/order_strategies/history', { account: this.acct(p.account), type: p.type, limit: p.limit, offset: p.offset });
  }

  /** GET /order_strategies/{id} */
  async getOrderStrategy(strategyId: string, account?: string) {
    return this.get(`/order_strategies/${encodeURIComponent(strategyId)}`, { account: this.acct(account) });
  }

  /** GET /order_strategies/{id}/timeline */
  async getOrderStrategyTimeline(strategyId: string, account?: string) {
    return this.get(`/order_strategies/${encodeURIComponent(strategyId)}/timeline`, { account: this.acct(account) });
  }

  // ─── Orders (signed) ────────────────────────────────────────────────

  /** POST /orders/create (`create_order`) — limit order, optional TP/SL and expiry. */
  async createLimitOrder(p: R.PacificaLimitOrderParams) {
    return this.execute<T.PacificaOrderResult>(R.limitOrderRequest(this.applyBuilderDefault(p)));
  }

  /** POST /orders/create_market (`create_market_order`). */
  async createMarketOrder(p: R.PacificaMarketOrderParams) {
    return this.execute<T.PacificaOrderResult>(R.marketOrderRequest(this.applyBuilderDefault(p)));
  }

  /** POST /orders/stop/create (`create_stop_order`). */
  async createStopOrder(p: R.PacificaStopOrderParams) {
    return this.execute<T.PacificaOrderResult>(R.stopOrderRequest(this.applyBuilderDefault(p)));
  }

  /** POST /positions/tpsl (`set_position_tpsl`). */
  async setPositionTpsl(p: R.PacificaPositionTpslParams) {
    return this.execute(R.positionTpslRequest(this.applyBuilderDefault(p)));
  }

  /** POST /orders/cancel (`cancel_order`). */
  async cancelOrder(p: R.PacificaOrderRef) {
    return this.execute(R.cancelOrderRequest(p));
  }

  /** POST /orders/cancel_all (`cancel_all_orders`) — every market unless `symbol`. Also cancels TWAP orders. */
  async cancelAllOrders(p: R.PacificaCancelAllParams = {}) {
    return this.execute<{ cancelled_count: number }>(R.cancelAllOrdersRequest(p));
  }

  /** POST /orders/stop/cancel (`cancel_stop_order`). */
  async cancelStopOrder(p: R.PacificaOrderRef) {
    return this.execute(R.cancelStopOrderRequest(p));
  }

  /** POST /orders/edit (`edit_order`) — cancel-replace as ALO with a new order id. */
  async editOrder(p: R.PacificaEditOrderParams) {
    return this.execute<T.PacificaOrderResult>(R.editOrderRequest(p));
  }

  /** POST /orders/batch — up to 10 individually signed actions, executed in order. */
  async batchOrders(actions: R.PacificaBatchActionInput[]) {
    return this.post<T.PacificaBatchResult>('/orders/batch', { actions: await this.signBatch(R.batchSpecs(this.applyBatchBuilderDefault(actions))) });
  }

  /** POST /orders/twap/create (`create_twap_order`). */
  async createTwapOrder(p: R.PacificaTwapOrderParams) {
    return this.execute(R.twapOrderRequest(this.applyBuilderDefault(p)));
  }

  /** POST /game/deposit (`deposit_to_game`) — Print order (locks the deposit; optional builder code). */
  async createPrintOrder(p: R.PacificaPrintOrderParams) {
    return this.execute<{ game_account_address: string }>(R.printOrderRequest(this.applyBuilderDefaultTo(p, p.game)));
  }

  /** POST /orders/twap/cancel (`cancel_twap_order`). */
  async cancelTwapOrder(p: R.PacificaOrderRef) {
    return this.execute(R.cancelTwapOrderRequest(p));
  }

  /** POST /order_strategies/create — OCO, conditional, trailing stop, chase, swarm, trigger swarm, TWAP. */
  async createOrderStrategy(p: R.PacificaStrategyParams) {
    return this.execute(R.createOrderStrategyRequest(p));
  }

  /** POST /order_strategies/edit — full replacement guarded by `expectedRevision`. */
  async editOrderStrategy(p: R.PacificaEditStrategyParams) {
    return this.execute(R.editOrderStrategyRequest(p));
  }

  /** POST /order_strategies/cancel */
  async cancelOrderStrategy(strategyId: string) {
    return this.execute(R.cancelOrderStrategyRequest(strategyId));
  }

  // ─── Account & positions (signed) ───────────────────────────────────

  /** POST /account/leverage (`update_leverage`) — open positions can only increase leverage. */
  async updateLeverage(p: { symbol: string; leverage: number }) {
    return this.execute(R.updateLeverageRequest(p));
  }

  /** POST /account/margin (`update_margin_mode`) — not allowed with an open position. */
  async updateMarginMode(p: { symbol: string; isIsolated: boolean }) {
    return this.execute(R.updateMarginModeRequest(p));
  }

  /** POST /positions/add_isolated_margin (`add_isolated_margin`). */
  async addIsolatedMargin(p: { symbol: string; amount: string }) {
    return this.execute(R.addIsolatedMarginRequest(p));
  }

  /** POST /account/settings (`update_account_settings`) — leaderboard privacy mode. */
  async updateAccountSettings(p: { privacyMode: 'none' | 'anonymous' | 'hidden' }) {
    return this.execute(R.updateAccountSettingsRequest(p));
  }

  /** POST /account/settings/spot (`update_account_spot_settings`). */
  async updateSpotSettings(p: { symbol: string; unifiedMarginExcluded: boolean }) {
    return this.execute(R.updateSpotSettingsRequest(p));
  }

  /** POST /account/settings/auto_lend_disabled (`set_auto_lend_disabled`); null resets to default. */
  async setAutoLendDisabled(disabled: boolean | null) {
    return this.execute(R.setAutoLendDisabledRequest(disabled));
  }

  /** POST /account/builder_codes/approve (`approve_builder_code`). */
  async approveBuilderCode(p: { builderCode: string; maxFeeRate: string }) {
    return this.execute(R.approveBuilderCodeRequest(p));
  }

  /** POST /account/builder_codes/revoke (`revoke_builder_code`). */
  async revokeBuilderCode(builderCode: string) {
    return this.execute(R.revokeBuilderCodeRequest(builderCode));
  }

  /** POST /builder/update_fee_rate (`update_builder_code_fee_rate`) — builder-code owner only. */
  async updateBuilderFeeRate(p: { builderCode: string; feeRate: string }) {
    return this.execute(R.updateBuilderFeeRateRequest(p));
  }

  /** POST /referral/user/code/claim (`claim_referral_code`). */
  async claimReferralCode(code: string) {
    return this.execute(R.claimReferralCodeRequest(code));
  }

  // ─── Wallet (signed) ────────────────────────────────────────────────

  /** POST /account/withdraw (`withdraw`) — USDC to the account's Solana wallet ($1 fee). */
  async withdraw(p: R.PacificaWithdrawParams) {
    return this.execute(R.withdrawRequest(p));
  }

  /** POST /account/spot_asset/withdraw (`withdraw_spot_asset`). */
  async withdrawSpotAsset(p: R.PacificaWithdrawParams & { symbol: string }) {
    return this.execute(R.withdrawSpotAssetRequest(p));
  }

  /**
   * On-chain USDC deposit into the exchange (Solana transaction from the account's wallet; main key only).
   * Mainnet moves real USDC (min 10). Testnet deposits USDP.
   */
  async depositUsdc(p: {
    amount: string;
    rpcUrl?: string;
    computeUnitPrice?: bigint;
    confirm?: boolean;
    onchain?: Partial<PacificaOnchainConfig>;
  }): Promise<SendTransactionResult & { amount: string; baseUnits: string; depositor: string }> {
    const signer = this.mainSigner();
    const { instructions, baseUnits } = this.depositInstructions(signer.publicKey, p);
    const res = await signAndSend({ rpcUrl: this.rpcUrl(p.rpcUrl), signer, instructions, confirm: p.confirm });
    return { ...res, amount: p.amount, baseUnits: baseUnits.toString(), depositor: signer.publicKey };
  }

  /** Instructions and resolved accounts of an on-chain deposit, without sending (dry-run previews). */
  depositInstructions(
    depositor: string,
    p: { amount: string; computeUnitPrice?: bigint; onchain?: Partial<PacificaOnchainConfig> },
  ): { instructions: Instruction[]; baseUnits: bigint; accounts: ReturnType<typeof depositAccounts> } {
    const baseUnits = usdcToBaseUnits(p.amount);
    const accounts = depositAccounts(depositor, onchainConfig(this.env, p.onchain));
    const instructions: Instruction[] = [];
    if (p.computeUnitPrice !== undefined) instructions.push(computeUnitPriceInstruction(p.computeUnitPrice));
    instructions.push(depositInstruction(accounts, baseUnits));
    return { instructions, baseUnits, accounts };
  }

  /** Testnet only: mint test USDP to the wallet (then `depositUsdc` it into the exchange). */
  async mintTestUsdc(p: { amount: string; rpcUrl?: string; confirm?: boolean }) {
    if (this.env !== 'testnet') throw new Error('mint_test_usdc exists on the testnet program only (set env=testnet)');
    const signer = this.mainSigner();
    const baseUnits = usdcToBaseUnits(p.amount);
    const ix = mintTestUsdcInstruction(signer.publicKey, onchainConfig('testnet'), baseUnits);
    const res = await signAndSend({ rpcUrl: this.rpcUrl(p.rpcUrl), signer, instructions: [ix], confirm: p.confirm });
    return { ...res, amount: p.amount, baseUnits: baseUnits.toString(), wallet: signer.publicKey };
  }

  // ─── Subaccounts (signed) ───────────────────────────────────────────

  /**
   * POST /account/subaccount/create — cross-signed: the subaccount signs the main account address
   * (`subaccount_initiate`), the main account signs that signature (`subaccount_confirm`), same timestamp.
   * The subaccount must be a fresh address. Requires the main account key (not an agent).
   */
  async createSubaccount(p: { subPrivateKey?: string; subSigner?: PacificaSigner }) {
    return this.post('/account/subaccount/create', await this.buildCreateSubaccountBody(p));
  }

  /** Body of a subaccount creation (exposed for previews/tests). */
  async buildCreateSubaccountBody(p: { subPrivateKey?: string; subSigner?: PacificaSigner; timestamp?: number }) {
    const main = this.mainSigner();
    const sub = p.subSigner ?? (p.subPrivateKey ? createKeypairSigner(p.subPrivateKey) : undefined);
    if (!sub) throw new Error('subPrivateKey or subSigner is required');
    const timestamp = p.timestamp ?? this.now();
    const expiryWindow = this.expiryWindow();
    const subSig = await signPayload({
      type: 'subaccount_initiate',
      data: { account: main.publicKey },
      signer: sub,
      timestamp,
      expiryWindow,
    });
    const mainSig = await signPayload({
      type: 'subaccount_confirm',
      data: { signature: subSig.signature },
      signer: main,
      timestamp,
      expiryWindow,
    });
    return {
      main_account: main.publicKey,
      subaccount: sub.publicKey,
      main_signature: mainSig.signature,
      sub_signature: subSig.signature,
      timestamp,
      expiry_window: expiryWindow,
    };
  }

  /** POST /account/subaccount/list (`list_subaccounts`). */
  async listSubaccounts() {
    return this.execute(R.listSubaccountsRequest());
  }

  /** POST /account/subaccount/transfer (`transfer_funds`) — USDC between main and subaccounts. */
  async transferFunds(p: { toAccount: string; amount: string; idempotencyKey?: string }) {
    return this.execute(R.transferFundsRequest(p));
  }

  /** POST /account/subaccount/spot_asset/transfer (`transfer_spot_asset`). */
  async transferSpotAsset(p: { toAccount: string; symbol: string; amount: string; idempotencyKey?: string }) {
    return this.execute(R.transferSpotAssetRequest(p));
  }

  // ─── Agent wallets & API config keys (signed) ───────────────────────

  /** POST /agent/bind (`bind_agent_wallet`) — signed by the account key. */
  async bindAgentWallet(agentWallet: string) {
    return this.execute(R.bindAgentWalletRequest(agentWallet), { mainKey: true });
  }

  /** POST /agent/list (`list_agent_wallets`). */
  async listAgentWallets() {
    return this.execute(R.listAgentWalletsRequest());
  }

  /** POST /agent/revoke (`revoke_agent_wallet`). */
  async revokeAgentWallet(agentWallet: string) {
    return this.execute(R.revokeAgentWalletRequest(agentWallet));
  }

  /** POST /agent/revoke_all (`revoke_all_agent_wallets`). */
  async revokeAllAgentWallets() {
    return this.execute(R.revokeAllAgentWalletsRequest());
  }

  /** POST /agent/ip_whitelist/list (`list_agent_ip_whitelist`). */
  async listAgentIpWhitelist(agentWallet: string) {
    return this.execute(R.listAgentIpWhitelistRequest(agentWallet));
  }

  /** POST /agent/ip_whitelist/add (`add_agent_whitelisted_ip`). */
  async addAgentWhitelistedIp(agentWallet: string, ipAddress: string) {
    return this.execute(R.addAgentWhitelistedIpRequest(agentWallet, ipAddress));
  }

  /** POST /agent/ip_whitelist/remove (`remove_agent_whitelisted_ip`). */
  async removeAgentWhitelistedIp(agentWallet: string, ipAddress: string) {
    return this.execute(R.removeAgentWhitelistedIpRequest(agentWallet, ipAddress));
  }

  /** POST /agent/ip_whitelist/toggle (`set_agent_ip_whitelist_enabled`). */
  async setAgentIpWhitelistEnabled(agentWallet: string, enabled: boolean) {
    return this.execute(R.setAgentIpWhitelistEnabledRequest(agentWallet, enabled));
  }

  /** POST /account/api_keys/create (`create_api_key`) — API config key for rate limits (max 5). */
  async createApiKey() {
    return this.execute(R.createApiKeyRequest());
  }

  /** POST /account/api_keys/revoke (`revoke_api_key`). */
  async revokeApiKey(apiKey: string) {
    return this.execute(R.revokeApiKeyRequest(apiKey));
  }

  /** POST /account/api_keys (`list_api_keys`). */
  async listApiKeys() {
    return this.execute(R.listApiKeysRequest());
  }

  // ─── Vaults (signed) ────────────────────────────────────────────────

  async createVault(p: R.PacificaCreateVaultParams) {
    return this.execute(R.createVaultRequest(p));
  }
  async depositToVault(p: { lake: string; amount: string; idempotencyKey?: string }) {
    return this.execute(R.depositToVaultRequest(p));
  }
  async withdrawFromVault(p: { lake: string; shares: string; idempotencyKey?: string }) {
    return this.execute(R.withdrawFromVaultRequest(p));
  }
  async claimVaultManager(p: { lake: string; depositAmount: string }) {
    return this.execute(R.claimVaultManagerRequest(p));
  }
  async claimVaultReferralCode(p: { lake: string; code: string }) {
    return this.execute(R.claimVaultReferralCodeRequest(p));
  }
  async updateVaultDepositCap(p: { lake: string; depositCap: string | null }) {
    return this.execute(R.updateVaultDepositCapRequest(p));
  }
  async addVaultWhitelist(p: { lake: string; symbols: string[] }) {
    return this.execute(R.vaultSymbolListRequest('whitelist', 'add', p));
  }
  async removeVaultWhitelist(p: { lake: string; symbols: string[] }) {
    return this.execute(R.vaultSymbolListRequest('whitelist', 'remove', p));
  }
  async addVaultBlacklist(p: { lake: string; symbols: string[] }) {
    return this.execute(R.vaultSymbolListRequest('blacklist', 'add', p));
  }
  async removeVaultBlacklist(p: { lake: string; symbols: string[] }) {
    return this.execute(R.vaultSymbolListRequest('blacklist', 'remove', p));
  }
  async addVaultMaxLeverage(p: { lake: string; symbols: string[]; maxLeverage: string }) {
    return this.execute(R.addVaultMaxLeverageRequest(p));
  }
  async removeVaultMaxLeverage(p: { lake: string; symbols: string[] }) {
    return this.execute(R.removeVaultMaxLeverageRequest(p));
  }

  // ─── Two-factor (signed; TOTP) ──────────────────────────────────────

  async getTwoFactorStatus() {
    return this.execute(R.twoFactorStatusRequest());
  }
  async beginTotpEnrollment(p: { label: string; twoFactor?: R.PacificaTwoFactorProof }) {
    return this.execute(R.beginTotpEnrollmentRequest(p), { mainKey: true });
  }
  async finishTotpEnrollment(p: { enrollmentId: string; code: string }) {
    return this.execute(R.finishTotpEnrollmentRequest(p), { mainKey: true });
  }
  async disableTwoFactor(proof: R.PacificaTwoFactorProof) {
    return this.execute(R.disableTwoFactorRequest(proof), { mainKey: true });
  }
  async removeTwoFactorFactor(p: { factorId: string; proof: R.PacificaTwoFactorProof }) {
    return this.execute(R.removeTwoFactorFactorRequest(p), { mainKey: true });
  }
  async renameTwoFactorFactor(p: { factorId: string; label: string }) {
    return this.execute(R.renameTwoFactorFactorRequest(p), { mainKey: true });
  }
  async regenerateRecoveryKeys(proof: R.PacificaTwoFactorProof) {
    return this.execute(R.regenerateRecoveryKeysRequest(proof), { mainKey: true });
  }

  // ─── Transport ──────────────────────────────────────────────────────

  /**
   * Sign a request spec and POST it. `mainKey` forces the account key even when an agent is configured
   * (always the case for `R.MAIN_KEY_OPERATIONS`).
   */
  async execute<T = unknown>(spec: R.PacificaRequestSpec, opts: { mainKey?: boolean } = {}): Promise<T> {
    return this.post<T>(spec.path, await this.signRequest(spec, opts));
  }

  /** Signed body for a spec (header + data + unsigned fields). Also used by the WebSocket client. */
  async signRequest(spec: R.PacificaRequestSpec, opts: { mainKey?: boolean; timestamp?: number } = {}): Promise<Record<string, unknown>> {
    const mainKey = opts.mainKey || R.MAIN_KEY_OPERATIONS.has(spec.type);
    const ctx = mainKey ? { signer: this.mainSigner(), account: this.requireAccount() } : this.signingContext();
    const signed = await signPayload({
      type: spec.type,
      data: spec.data,
      signer: ctx.signer,
      account: ctx.account,
      agentWallet: 'agentWallet' in ctx ? ctx.agentWallet : undefined,
      timestamp: opts.timestamp ?? this.now(),
      expiryWindow: this.expiryWindow(),
    });
    return spec.unsigned ? { ...signed.body, ...spec.unsigned } : signed.body;
  }

  /** Sign every batch action with its own operation type. */
  async signBatch(actions: R.PacificaBatchActionSpec[], opts: { timestamp?: number } = {}) {
    const out: Array<{ type: string; data: Record<string, unknown> }> = [];
    for (const a of actions) {
      out.push({ type: a.type, data: await this.signRequest({ path: '/orders/batch', type: a.operationType, data: a.data }, opts) });
    }
    return out;
  }

  /** Unsigned GET on any path below /api/v1 (raw access). */
  get<T = unknown>(path: string, query: Query = {}): Promise<T> {
    return this.call('GET', path, { query: buildQuery(compact(query) as QueryParams) }) as Promise<T>;
  }

  /** POST a prebuilt body on any path below /api/v1 (raw access). */
  post<T = unknown>(path: string, body: Record<string, unknown>): Promise<T> {
    return this.call('POST', path, { body: JSON.stringify(body) }) as Promise<T>;
  }

  private async call(method: 'GET' | 'POST', path: string, o: { query?: string; body?: string }): Promise<unknown> {
    const url = this.baseUrl + normalizeApiPath(path);
    const headers: Record<string, string> = {};
    if (this.creds.apiKey) headers['PF-API-KEY'] = this.creds.apiKey;
    try {
      const res = await requestRaw(url, { method, headers, query: o.query, body: o.body, timeoutMs: this.opts.timeoutMs });
      this.lastRateLimit = parseRateLimit(res.headers);
      return unwrapPacifica(res.data);
    } catch (err) {
      if (err instanceof HttpError) {
        const e = asPacificaError(err.body, err.status);
        if (e) throw e;
      }
      throw err;
    }
  }

  /**
   * Apply the `builderCode` option to order params that don't set one (`builderCode: null` opts out).
   * Spot symbols (`X-USDC`) are skipped: the API rejects builder codes there (error 108).
   */
  applyBuilderDefault<T extends R.PacificaBuilderParams & { symbol: string }>(p: T): T {
    return this.applyBuilderDefaultTo(p, p.symbol);
  }

  /** Same for batch inputs: typed `params` and native `data` of Create / CreateMarket / SetPositionTpsl. */
  applyBatchBuilderDefault(actions: R.PacificaBatchActionInput[]): R.PacificaBatchActionInput[] {
    return actions.map((a) => {
      if (a.type !== 'Create' && a.type !== 'CreateMarket' && a.type !== 'SetPositionTpsl') return a;
      if ('params' in a) return { ...a, params: this.applyBuilderDefault(a.params as R.PacificaBuilderParams & { symbol: string }) } as R.PacificaBatchActionInput;
      const d = a.data;
      const code = namedCode(this.opts.builderCode);
      if ('builder_code' in d || !code || typeof d.symbol !== 'string' || isSpotSymbol(d.symbol)) return a;
      const extra: Record<string, unknown> = { builder_code: code };
      if (d.fee_rate === undefined && this.opts.builderFeeRate !== undefined) extra.fee_rate = this.opts.builderFeeRate;
      return { type: a.type, data: { ...d, ...extra } };
    });
  }

  private applyBuilderDefaultTo<T extends R.PacificaBuilderParams>(p: T, symbol: string): T {
    const code = namedCode(this.opts.builderCode);
    if (p.builderCode !== undefined || !code || isSpotSymbol(symbol)) return p;
    return { ...p, builderCode: code, feeRate: p.feeRate ?? this.opts.builderFeeRate };
  }

  private acct(account?: string): string {
    const a = account ?? this.account;
    if (!a) throw new ExchangeError('pacifica', undefined, 'account address is required (pass it or configure credentials)');
    return a;
  }

  private requireAccount(): string {
    return this.acct();
  }

  private signingContext(): SigningContext {
    if (this.ctx) return this.ctx;
    const c = this.creds;
    if (c.signer) {
      this.ctx = { signer: c.signer, account: c.account ?? c.signer.publicKey, agentWallet: c.agentWallet };
    } else if (c.agentPrivateKey) {
      const signer = createKeypairSigner(c.agentPrivateKey);
      const account = c.account ?? (c.privateKey ? this.mainSigner().publicKey : undefined);
      if (!account) throw new ExchangeError('pacifica', undefined, 'account address is required when signing with an agent wallet');
      this.ctx = { signer, account, agentWallet: c.agentWallet ?? signer.publicKey };
    } else if (c.privateKey) {
      const signer = this.mainSigner();
      this.ctx = { signer, account: c.account ?? signer.publicKey };
    } else {
      throw new MissingCredentialsError(
        'pacifica: a private key or agent wallet key is required for signed requests',
        '2oolkit config set pacifica privateKey  /  2oolkit config set pacifica agentPrivateKey',
        'pacifica',
        undefined,
        ['privateKey'],
      );
    }
    return this.ctx;
  }

  private mainSigner(): PacificaSigner {
    if (this.mainSignerCache) return this.mainSignerCache;
    if (this.creds.privateKey) this.mainSignerCache = createKeypairSigner(this.creds.privateKey);
    else if (this.creds.signer && !this.creds.agentWallet) this.mainSignerCache = this.creds.signer;
    else {
      throw new MissingCredentialsError(
        'pacifica: this operation needs the account private key (agent wallets cannot sign it)',
        '2oolkit config set pacifica privateKey',
        'pacifica',
        undefined,
        ['privateKey'],
      );
    }
    return this.mainSignerCache;
  }

  private rpcUrl(override?: string): string {
    return override ?? this.opts.solanaRpcUrl ?? PACIFICA_SOLANA_RPC_URLS[this.env];
  }

  private expiryWindow(): number {
    return this.opts.expiryWindow ?? DEFAULT_EXPIRY_WINDOW;
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }
}

function candleQuery(p: { symbol: string; interval: string; startTime: number; endTime?: number; limit?: number }): Query {
  return {
    symbol: p.symbol,
    interval: p.interval,
    start_time: p.startTime,
    end_time: p.endTime,
    // Design choice: clamp so an oversized limit never yields a raw HTTP 400.
    limit: p.limit === undefined ? undefined : Math.min(Math.max(1, Math.floor(p.limit)), CANDLE_MAX_BARS),
  };
}

const ENVELOPE_KEYS = new Set(['success', 'data', 'error', 'code', 'error_id']);

/**
 * Unwrap `{ success, data, error, code }` once. Extra top-level keys (`next_cursor`, `has_more`,
 * `last_order_id`) are kept next to `data`. Throws ExchangeError on `success: false`.
 */
export function unwrapPacifica(body: unknown): unknown {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return body;
  const b = body as Record<string, unknown>;
  const err = asPacificaError(b);
  if (err) throw err;
  if (!('success' in b) && !('data' in b)) return b;
  const extras = Object.keys(b).filter((k) => !ENVELOPE_KEYS.has(k));
  if (!('data' in b)) return extras.length ? b : { success: b.success ?? true };
  if (extras.length > 0) {
    const out: Record<string, unknown> = { data: b.data };
    for (const k of extras) out[k] = b[k];
    return out;
  }
  return b.data ?? { success: true };
}

function asPacificaError(body: unknown, status?: number): ExchangeError | undefined {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const b = body as Record<string, unknown>;
  const failed = b.success === false || (b.success === undefined && typeof b.error === 'string' && b.error !== '' && !('data' in b && b.data));
  if (!failed) return undefined;
  // `error_id` is the stable name (docs "Error codes"); `unspecified` carries no information, so the numeric
  // `code` (HTTP status, or the 422 business-error code) is used instead (live testnet probe 2026-12-05).
  const errorId = typeof b.error_id === 'string' && b.error_id && b.error_id !== 'unspecified' ? b.error_id : undefined;
  const code = errorId ?? (b.code as number | string | undefined);
  const msg = typeof b.error === 'string' && b.error ? b.error : 'request failed';
  const detail = errorId && b.code !== undefined && b.code !== null ? ` (code ${b.code})` : '';
  return new ExchangeError('pacifica', code ?? undefined, msg + detail, body, status);
}

/**
 * True for a rejection caused by the builder code: business error 50 (`INVALID_BUILDER_CODE`), 108
 * (`BUILDER_CODE_NOT_SUPPORTED_FOR_SPOT`), a builder-related `error_id`, or a message naming the builder
 * code / approval (docs "Builder Program → Error Handling": unknown code, not approved, rate above the approval).
 */
export function isBuilderCodeError(err: unknown): boolean {
  if (!(err instanceof ExchangeError) || err.exchange !== 'pacifica') return false;
  const d = (err.data ?? {}) as Record<string, unknown>;
  if (d.code === 50 || d.code === 108 || err.code === 50 || err.code === 108) return true;
  if (typeof d.error_id === 'string' && /builder/i.test(d.error_id)) return true;
  return /builder|max_fee_rate|fee rate/i.test(err.message);
}

/** `ratelimit: "credits";r=1200;t=32` + `ratelimit-policy: "credits";q=1250;w=60`. */
export function parseRateLimit(headers: Headers): PacificaRateLimit | undefined {
  const rl = headers.get('ratelimit');
  const pol = headers.get('ratelimit-policy');
  if (!rl && !pol) return undefined;
  const num = (s: string | null, k: string) => {
    const m = s ? new RegExp(`[;,\\s]${k}=(\\d+)`).exec(s) : null;
    return m ? Number(m[1]) : undefined;
  };
  return compact({ remaining: num(rl, 'r'), resetSeconds: num(rl, 't'), quota: num(pol, 'q'), window: num(pol, 'w') });
}
