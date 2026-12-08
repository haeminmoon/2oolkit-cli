import Decimal from 'decimal.js';
import { buildQuery, HttpError, request, type HttpMethod, type QueryParams } from '../../core/http';
import { ExchangeError } from '../../core/errors';
import {
  QFEX_BANK_ACCOUNT_TYPES,
  QFEX_DEFAULT_BUILDER_CODE,
  QFEX_ENDPOINTS,
  QFEX_FIAT_DEPOSIT_RAILS,
  QFEX_FIAT_WITHDRAW_RAILS,
  QFEX_FUNDING_NETWORKS,
  QFEX_HOLIDAY_MARKETS,
  QFEX_ID,
  QFEX_NO_BALANCE_DETAIL,
  QFEX_UUID_RE,
  type QfexCandleResolution,
  type QfexEndpoints,
  type QfexEnv,
  type QfexFiatDepositRail,
  type QfexFundingNetwork,
  type QfexHolidayMarket,
  type QfexMarginMode,
} from './constants';
import { QfexValidationError } from './errors';
import { QfexMarketStream, type QfexMarketStreamOptions } from './market-stream';
import { buildLeverageParams } from './orders';
import { qfexRestHeaders } from './signing';
import { QfexTradeSession, type QfexTradeSessionOptions } from './trade';
import type {
  Decimalish,
  QfexAccountBalance,
  QfexBankAccountParams,
  QfexBbo,
  QfexBuilderReportQuery,
  QfexCandle,
  QfexContract,
  QfexExecutionsQuery,
  QfexFiatWithdrawParams,
  QfexHistoricOrdersQuery,
  QfexOrderbook,
  QfexPositionsResponse,
  QfexRefdataSymbol,
  QfexTransferParams,
  QfexUserTradesQuery,
  QfexWithdrawParams,
} from './types';
import { num, stringifyWire } from './wire';
import { hideFromInspection } from '../../core/inspect';

/**
 * QFEX REST client (api.qfex.com) + funding service (banker.qfex.com) + factories for the two WebSockets.
 * Docs: https://docs.qfex.com — REST spec https://api.qfex.com/openapi.yaml
 *
 * Order entry, cancels, modifies, stops, TWAPs, open-order queries and leverage reads are WebSocket-only:
 * use `createTradeSession()` / `withTradeSession()`.
 *
 * Auth: x-qfex-public-key / x-qfex-hmac-signature / x-qfex-nonce / x-qfex-timestamp, signature =
 * hex(HMAC-SHA256(secret, `${nonce}:${unix_ts}`)); optional x-qfex-requested-account-id selects a subaccount.
 */
export interface QfexCredentials {
  /** Public API key (`qfex_pub_…`). */
  apiKey?: string;
  secretKey?: string;
  /** Subaccount UUID. Omit for the primary account. Applied to REST (header) and trade-WS auth. */
  accountId?: string;
}

export interface QfexClientOptions {
  env?: QfexEnv;
  /** Per-host overrides (tests, proxies). */
  endpoints?: Partial<QfexEndpoints>;
  /** Pin a REST contract (`api_version`, e.g. `2026-10-29`). Default: latest. */
  apiVersion?: string;
  /** Builder code for trade-WS sessions. `undefined` → default (`QFEX_DEFAULT_BUILDER_CODE`), `null`/'' → none. */
  builderCode?: string | null;
  timeoutMs?: number;
  /** Retries for idempotent GETs on 408/429/502/503/504 and network errors (default 2). POSTs are never retried. */
  getRetries?: number;
}

export type QfexHost = 'rest' | 'banker';

export interface QfexRawRequest {
  query?: QueryParams;
  body?: unknown;
  /** Sign the request. */
  auth?: boolean;
  /** Send x-qfex-requested-account-id when an accountId is configured (default true). */
  accountHeader?: boolean;
  host?: QfexHost;
  /** 'text' returns the raw body (CSV exports). Default 'json'. */
  responseType?: 'json' | 'text';
}

/** Date | epoch ms | ISO string → RFC 3339 without fractional seconds (the format the candle endpoints accept). */
export function toIsoSeconds(t: Date | number | string): string {
  if (typeof t === 'string') return t;
  const d = typeof t === 'number' ? new Date(t) : t;
  if (Number.isNaN(d.getTime())) throw new QfexValidationError(`invalid time: ${String(t)}`);
  return d.toISOString().replace(/\.\d+Z$/, 'Z');
}

/** Date | epoch ms | string → YYYY-MM-DD (UTC). */
export function toIsoDate(t: Date | number | string): string {
  if (typeof t === 'string') return t;
  return toIsoSeconds(t).slice(0, 10);
}

type TimeInput = Date | number | string;

const RETRYABLE_STATUS = new Set([408, 429, 502, 503, 504]);

export class QfexClient {
  readonly env: QfexEnv;
  readonly endpoints: QfexEndpoints;
  readonly accountId?: string;
  readonly builderCode?: string;

  constructor(
    private readonly creds: QfexCredentials = {},
    private readonly opts: QfexClientOptions = {},
  ) {
    hideFromInspection(this, 'creds'); // not listed by console.log / JSON.stringify
    this.env = opts.env ?? 'prod';
    if (!QFEX_ENDPOINTS[this.env]) throw new QfexValidationError(`unknown env "${this.env}" (prod | uat)`);
    this.endpoints = { ...QFEX_ENDPOINTS[this.env], ...opts.endpoints };
    // A typo in the account id must not silently fall back to the primary account.
    const accountId = creds.accountId?.trim();
    if (accountId) {
      if (!QFEX_UUID_RE.test(accountId)) throw new QfexValidationError(`accountId must be a subaccount UUID, got "${accountId}"`);
      this.accountId = accountId.toLowerCase();
    }
    const bc = opts.builderCode === undefined ? QFEX_DEFAULT_BUILDER_CODE : opts.builderCode;
    this.builderCode = bc && !['none', 'off', 'false'].includes(bc.toLowerCase()) ? bc : undefined;
  }

  get hasCredentials(): boolean {
    return !!(this.creds.apiKey && this.creds.secretKey);
  }

  // ─── Market data (public) ─────────────────────────────────────────────

  /** GET /refdata — symbol reference data (tick/lot, min/max qty, live price band, market hours, OI limits). */
  async getRefdata(symbol?: string): Promise<QfexRefdataSymbol[]> {
    const res = await this.get<{ data: QfexRefdataSymbol[] | null }>('/refdata', { ticker: symbol });
    return res.data ?? [];
  }

  /** One symbol's refdata; throws when unknown. */
  async getMarket(symbol: string): Promise<QfexRefdataSymbol> {
    const rows = await this.getRefdata(symbol);
    const m = rows.find((r) => r.symbol === symbol);
    if (!m) throw new QfexValidationError(`unknown QFEX symbol "${symbol}" (expected e.g. AAPL-USD)`);
    return m;
  }

  /** GET /md/contracts — last price, 24 h volume, open interest, index price, current/next funding. */
  async getContracts(symbol?: string): Promise<QfexContract[]> {
    const res = await this.get<{ data: QfexContract[] | null }>('/md/contracts', { symbol });
    return res.data ?? [];
  }

  /** GET /md/orderbook/{ticker}. Raw payload — REST pads empty ticks with quantity "0" (see `cleanOrderbook`). */
  getOrderbook(symbol: string): Promise<QfexOrderbook> {
    return this.get<QfexOrderbook>(`/md/orderbook/${encodeURIComponent(symbol)}`);
  }

  /** Best bid/offer from the REST book (zero-quantity padding removed). Throws when one side is empty. */
  async getBbo(symbol: string): Promise<QfexBbo> {
    const book = cleanOrderbook(await this.getOrderbook(symbol));
    const bid = book.bids[0];
    const ask = book.asks[0];
    if (!bid || !ask) throw new ExchangeError(QFEX_ID, undefined, `order book for ${symbol} is one-sided or empty`, book);
    const mid = new Decimal(bid[0]).plus(ask[0]).div(2);
    return {
      symbol,
      bid: bid[0],
      bidSize: bid[1],
      ask: ask[0],
      askSize: ask[1],
      mid: mid.toFixed(),
      spread: new Decimal(ask[0]).minus(bid[0]).toFixed(),
      timestamp: book.timestamp,
    };
  }

  /**
   * GET /candles/{symbol} — OHLCV between `from` and `to` (newest first; idle intervals are filled with zero volume).
   * The range is not capped server side (production observation: a 120-day 5-minute range returned ~34.5k rows).
   */
  async getCandles(symbol: string, params: { resolution: QfexCandleResolution; from: TimeInput; to?: TimeInput }): Promise<QfexCandle[]> {
    const res = await this.get<{ candles: QfexCandle[] | null }>(`/candles/${encodeURIComponent(symbol)}`, {
      resolution: params.resolution,
      fromISO: toIsoSeconds(params.from),
      toISO: toIsoSeconds(params.to ?? Date.now()),
    });
    return res.candles ?? [];
  }

  /** GET /funding/{symbol} — historic funding rates (forward-filled), bucketed by `intervalMinutes`. */
  getFundingHistory(symbol: string, params: { intervalMinutes: number; from: TimeInput; to?: TimeInput }) {
    return this.historic(`/funding/${encodeURIComponent(symbol)}`, { intervalMinutes: params.intervalMinutes }, params);
  }

  /** GET /open-interest/{symbol} — historic open interest (forward-filled). */
  getOpenInterestHistory(symbol: string, params: { intervalMinutes: number; from: TimeInput; to?: TimeInput }) {
    return this.historic(`/open-interest/${encodeURIComponent(symbol)}`, { intervalMinutes: params.intervalMinutes }, params);
  }

  /** GET /taker-volume/{symbol} — taker buy/sell quantity and notional per interval. */
  getTakerVolumeHistory(symbol: string, params: { intervalMinutes: number; from: TimeInput; to?: TimeInput }) {
    return this.historic(`/taker-volume/${encodeURIComponent(symbol)}`, { intervalMinutes: params.intervalMinutes }, params);
  }

  /** GET /underlier/{symbol} — underlier OHLC. `interval` like `1m`, `5m`, `1h`, `1d`. */
  getUnderlierHistory(symbol: string, params: { interval: string; from: TimeInput; to?: TimeInput }) {
    return this.historic(`/underlier/${encodeURIComponent(symbol)}`, { interval: params.interval }, params);
  }

  /** GET /symbol-long-short/{symbol} — long vs short user counts. `interval` like `5m`, `1h`. */
  getLongShortHistory(symbol: string, params: { interval: string; from: TimeInput; to?: TimeInput }) {
    return this.historic(`/symbol-long-short/${encodeURIComponent(symbol)}`, { interval: params.interval }, params);
  }

  /** GET /funding-schedules — weekly funding-accrual hours per instrument (local time zone). */
  async getFundingSchedules(symbol?: string): Promise<unknown[]> {
    const res = await this.get<{ data: unknown[] | null }>('/funding-schedules', { ticker: symbol });
    return res.data ?? [];
  }

  /** GET /leverage — default margin group leverage tiers, position caps and margin-mode availability. */
  async getLeverageLimits(symbol?: string): Promise<unknown[]> {
    const res = await this.get<{ data: unknown[] | null }>('/leverage', { ticker: symbol });
    return res.data ?? [];
  }

  /** GET /settlement-prices */
  getSettlementPrices(params: { symbol?: string; start?: TimeInput; end?: TimeInput; limit?: number } = {}) {
    return this.get('/settlement-prices', {
      symbol: params.symbol,
      start: params.start !== undefined ? toIsoSeconds(params.start) : undefined,
      end: params.end !== undefined ? toIsoSeconds(params.end) : undefined,
      limit: params.limit,
    });
  }

  /** GET /settlement-calendar — entry active for `symbol` at `time` (default now). */
  getSettlementCalendar(params: { symbol?: string; time?: TimeInput } = {}) {
    return this.get('/settlement-calendar', {
      symbol: params.symbol,
      time: params.time !== undefined ? toIsoSeconds(params.time) : undefined,
    });
  }

  /** GET /market-holidays — reference-market holidays (≤ 366 days). Check `incomplete_markets` before trusting an empty list. */
  getMarketHolidays(params: { from: TimeInput; to: TimeInput; market?: QfexHolidayMarket }) {
    if (params.market !== undefined && !QFEX_HOLIDAY_MARKETS.includes(params.market)) {
      throw new QfexValidationError(`market must be one of ${QFEX_HOLIDAY_MARKETS.join(', ')}`);
    }
    return this.get('/market-holidays', { from: toIsoDate(params.from), to: toIsoDate(params.to), market: params.market });
  }

  /** GET /calendar — earnings and economic events (≤ 93 days). */
  getCalendar(params: { from: TimeInput; to: TimeInput }) {
    return this.get('/calendar', { from: toIsoDate(params.from), to: toIsoDate(params.to) });
  }

  /** GET /public/leaderboard — top 100 accounts by PnL (`sort=absolute`) or time-weighted return. */
  getLeaderboard(params: { duration?: string; sort?: string; query?: string } = {}) {
    return this.get('/public/leaderboard', { duration: params.duration, sort: params.sort, query: params.query });
  }

  /**
   * GET /defillama/metrics — exchange-wide volume and open interest per bucket.
   * The `interval` query is a Go duration in nanoseconds (undocumented; measured: 3600000000000 = 1 h buckets).
   */
  getExchangeMetrics(params: { from: TimeInput; to?: TimeInput; intervalMinutes?: number }) {
    const minutes = params.intervalMinutes ?? 60;
    if (!Number.isInteger(minutes) || minutes <= 0) throw new QfexValidationError('intervalMinutes must be a positive integer');
    return this.get('/defillama/metrics', {
      interval: String(BigInt(minutes) * 60_000_000_000n),
      fromISO: toIsoSeconds(params.from),
      toISO: toIsoSeconds(params.to ?? Date.now()),
    });
  }

  // ─── Account (private) ────────────────────────────────────────────────

  /**
   * GET /user/positions — positions + balance of the selected account.
   * An account that never deposited answers 500 "position balance not found" (measured) → empty positions, zero balance.
   */
  async getPositions(): Promise<QfexPositionsResponse> {
    try {
      const res = await this.privateGet<{ positions: QfexPositionsResponse['positions'] | null; balance: QfexPositionsResponse['balance'] }>(
        '/user/positions',
      );
      return { ...res, positions: res.positions ?? [] };
    } catch (err) {
      if (isNoBalanceError(err)) {
        return {
          positions: [],
          balance: { deposit: 0, realised_pnl: 0, order_margin: 0, position_margin: 0, unrealised_pnl: 0, net_funding: 0, available_balance: 0 },
        };
      }
      throw err;
    }
  }

  /** GET /user/subaccounts/balance — equity + available balance (all accounts with subaccount_ops, else the key's account). */
  async getAccountBalances(): Promise<QfexAccountBalance[]> {
    const res = await this.privateGet<{ accounts: QfexAccountBalance[] | null }>('/user/subaccounts/balance');
    return res.accounts ?? [];
  }

  /** GET /user/subaccounts/equity */
  async getAccountEquities(): Promise<unknown[]> {
    const res = await this.privateGet<{ accounts: unknown[] | null }>('/user/subaccounts/equity');
    return res.accounts ?? [];
  }

  /** GET /user/fees — maker/taker fee fractions per symbol (user level; unaffected by subaccount selection). */
  async getFees(): Promise<Record<string, { maker_fee: number; taker_fee: number }>> {
    const res = await this.privateGet<{ fees: Record<string, { maker_fee: number; taker_fee: number }> | null }>('/user/fees');
    return res.fees ?? {};
  }

  /** GET /user/account-equity — equity time series. duration: 1d | 1w | 1m | … (default 1w). */
  getEquityHistory(duration?: string) {
    return this.privateGet('/user/account-equity', { duration });
  }

  /** GET /user/historic-pnl — PnL change series. unit: number | percent; symbol: comma-separated filter. */
  getPnlHistory(params: { duration?: string; unit?: 'number' | 'percent'; symbol?: string } = {}) {
    return this.privateGet('/user/historic-pnl', { duration: params.duration, unit: params.unit, symbol: params.symbol });
  }

  /** GET /pnl — approximate first position per symbol per hour (realised/unrealised PnL, funding, fees). */
  getHourlyPnl(params: { symbol?: string; start?: TimeInput; end?: TimeInput; limitHours?: number } = {}) {
    return this.privateGet('/pnl', {
      symbol: params.symbol,
      start: params.start !== undefined ? toIsoSeconds(params.start) : undefined,
      end: params.end !== undefined ? toIsoSeconds(params.end) : undefined,
      limit_hours: params.limitHours,
    });
  }

  /** GET /user/volume — daily notional volume. range: 1w | 1m | ytd | all. */
  getVolume(params: { range?: string; symbol?: string } = {}) {
    return this.privateGet('/user/volume', { range: params.range, symbol: params.symbol });
  }

  /** GET /executions — funding payments, deposits, withdrawals, referral rewards, fee rebates. */
  getExecutions(q: QfexExecutionsQuery = {}) {
    return this.privateGet('/executions', {
      execution_type: q.executionType,
      symbol: q.symbol,
      start_time: q.startTime,
      end_time: q.endTime,
      limit: q.limit,
      sort_dir: q.sortDir,
    });
  }

  /** GET /user/flat-funding — net funding per symbol since the position was last flat. */
  getFlatFunding() {
    return this.privateGet('/user/flat-funding');
  }

  /** GET /user/trade — fills (executions) of the selected account. */
  getUserTrades(q: QfexUserTradesQuery = {}) {
    return this.privateGet('/user/trade', {
      exchange_order_id: q.exchangeOrderId,
      start: q.start,
      end: q.end,
      start_time: q.startTime,
      end_time: q.endTime,
      symbol: q.symbol,
      ordertype: q.orderType,
      orderdirection: q.orderDirection,
      limit: q.limit,
      offset: q.offset,
    });
  }

  /** GET /user/historic-orders — filled or terminally closed orders. */
  getHistoricOrders(q: QfexHistoricOrdersQuery = {}) {
    return this.privateGet('/user/historic-orders', {
      symbol: q.symbol,
      order_id: q.orderId,
      client_order_id: q.clientOrderId,
      order_side: q.orderSide,
      order_type: q.orderType,
      order_status: q.orderStatus,
      start: q.start,
      end: q.end,
      limit: q.limit,
      offset: q.offset,
    });
  }

  /** GET /user/historic-twaps — cancelled or completed TWAPs. */
  getHistoricTwaps(params: { symbol?: string; limit?: number } = {}) {
    return this.privateGet('/user/historic-twaps', { symbol: params.symbol, limit: params.limit });
  }

  /** GET /trades-csv — every trade as CSV text (returned verbatim, never JSON-parsed). */
  exportTradesCsv(): Promise<string> {
    return this.send<string>('GET', '/trades-csv', { auth: true, responseType: 'text' });
  }

  /** GET /historic-orders-csv — every historic order as CSV text. */
  exportHistoricOrdersCsv(): Promise<string> {
    return this.send<string>('GET', '/historic-orders-csv', { auth: true, responseType: 'text' });
  }

  /** GET /historic-twaps-csv — every historic TWAP as CSV text. */
  exportHistoricTwapsCsv(symbol?: string): Promise<string> {
    return this.send<string>('GET', '/historic-twaps-csv', { auth: true, responseType: 'text', query: { symbol } });
  }

  /** GET /user/referrals/notional-volume — 14-day and lifetime volume of you and your direct referrals. */
  getReferralVolume() {
    return this.privateGet('/user/referrals/notional-volume');
  }

  /** GET /user/referral-rewards — daily referral rewards (duration default 1w). */
  getReferralRewards(duration?: string) {
    return this.privateGet('/user/referral-rewards', { duration });
  }

  /** GET /affiliate-challenges/owned — trading challenges you own as an affiliate (view_balance key). */
  getOwnedAffiliateChallenges() {
    return this.privateGet('/affiliate-challenges/owned');
  }

  /** GET /affiliate-challenges/{challenge_id}/owner-leaderboard — configuration, prize pool, payouts and standings (owners only). */
  getAffiliateChallengeLeaderboard(challengeId: string) {
    if (!QFEX_UUID_RE.test(challengeId)) throw new QfexValidationError(`challenge_id must be a UUID, got "${challengeId}"`);
    return this.privateGet(`/affiliate-challenges/${encodeURIComponent(challengeId)}/owner-leaderboard`);
  }

  /** GET /user/builder-code — your most recent active builder code and fee shares. */
  getBuilderCode() {
    return this.privateGet('/user/builder-code');
  }

  /** POST /user/builder-code — create your builder code (qfex share ≥ 5000 bps, builder share 0–5000, sum ≤ 10000). */
  createBuilderCode(params: { qfexFeeShareBps: number; builderFeeShareBps: number }) {
    return this.privatePost('/user/builder-code', buildBuilderCodeBody(params));
  }

  // ─── Builder program ──────────────────────────────────────────────────

  /**
   * GET /builder/fills — attributed fill sides of your builder code(s), ordered by execution time.
   * Primary-account key with view_balance; window ≤ 31 days within the 35-day snapshot; 409 = cursor expired.
   */
  getBuilderFills(q: QfexBuilderReportQuery) {
    return this.send('GET', '/builder/fills', { auth: true, accountHeader: false, query: buildBuilderReportQuery(q) });
  }

  /** GET /builder/user-volume — attributed USD notional and fill count per QFEX user. Same window/cursor rules as fills. */
  getBuilderUserVolume(q: QfexBuilderReportQuery) {
    return this.send('GET', '/builder/user-volume', { auth: true, accountHeader: false, query: buildBuilderReportQuery(q) });
  }

  /**
   * GET /builder/web3/message (public) — the SIWE message a wallet signs to authorize a builder-issued trading key.
   * Valid for ten minutes; sign it unchanged.
   */
  getBuilderWalletMessage(params: { address: string; builderCode: string; domain?: string }): Promise<{ message: string }> {
    return this.get('/builder/web3/message', buildBuilderWalletMessageQuery(params));
  }

  /**
   * POST /builder/web3/api-key — create (or replace) the wallet user's main-account trading key, authenticated with the
   * builder's key (`register_user` permission). Returns `{user_id, account_id, public_key, secret_key}` — the secret is
   * returned only once.
   */
  createBuilderWalletApiKey(params: { message: string; signature: string }): Promise<{
    user_id: string;
    account_id: string;
    public_key: string;
    secret_key: string;
  }> {
    return this.send('POST', '/builder/web3/api-key', { auth: true, accountHeader: false, body: buildBuilderWalletKeyBody(params) });
  }

  /**
   * POST /user/leverage — set a symbol's leverage. Rejected while the symbol has a position or open orders.
   * Returns 503 when confirmation is slow (the change may still apply — re-read before retrying).
   */
  setLeverage(symbol: string, leverage: Decimalish): Promise<{ leverage: number }> {
    return this.privatePost('/user/leverage', buildLeverageParams(symbol, leverage));
  }

  /** POST /user/margin-mode — cross | isolated for a symbol (position closed and orders cancelled first). */
  setMarginMode(symbol: string, marginMode: QfexMarginMode): Promise<{ symbol: string; margin_mode: string }> {
    if (marginMode !== 'cross' && marginMode !== 'isolated') throw new QfexValidationError('margin_mode must be cross or isolated');
    return this.privatePost('/user/margin-mode', { symbol, margin_mode: marginMode });
  }

  // ─── Subaccounts ──────────────────────────────────────────────────────

  /** GET /user/subaccounts — secondary account ids (never the primary). Sent without the account-selection header. */
  async listSubaccounts(): Promise<string[]> {
    const res = await this.send<{ account_ids: string[] | null }>('GET', '/user/subaccounts', { auth: true, accountHeader: false });
    return res.account_ids ?? [];
  }

  /** POST /user/subaccounts — allocate a subaccount (irreversible: there is no delete endpoint). */
  async createSubaccount(name?: string): Promise<{ account_id: string }> {
    if (name !== undefined && name.length > 64) throw new QfexValidationError('subaccount name is limited to 64 characters');
    return this.send('POST', '/user/subaccounts', { auth: true, accountHeader: false, body: name ? { name } : {} });
  }

  /** POST /user/transfer — move balance between your primary account and subaccounts. 204 on success. */
  async transfer(params: QfexTransferParams): Promise<{ ok: true }> {
    await this.send('POST', '/user/transfer', {
      auth: true,
      accountHeader: false,
      query: buildTransferQuery(params),
      body: { amount: positiveAmount(params.amount, 'amount') },
    });
    return { ok: true };
  }

  // ─── Funding (banker.qfex.com) ────────────────────────────────────────

  // Funding acts on the primary account only ("Funding applies to the primary account" — programmatic-funding guide),
  // so these requests never carry the subaccount-selection header.

  /** GET /user/withdrawable-balance (api host) — primary account withdrawable USD. 503 when no current snapshot. */
  getWithdrawableBalance(): Promise<{ withdrawable_balance: number; as_of: string }> {
    return this.send('GET', '/user/withdrawable-balance', { auth: true, accountHeader: false });
  }

  /** GET /address — crypto deposit address (ARBITRUM_ONE → USDC, TRON → USDT). Provisions one on first call. */
  getDepositAddress(network: QfexFundingNetwork = 'ARBITRUM_ONE'): Promise<{ address: string; network: QfexFundingNetwork; asset: 'USDC' | 'USDT' }> {
    return this.banker('GET', '/address', { query: { network: fundingNetwork(network) } });
  }

  /**
   * POST /address/rotate — replace the deposit address (requires deposit_withdraw). Documented only in prose (endpoint
   * description + permission table); the network is sent as a query parameter like `GET /address`.
   */
  rotateDepositAddress(network: QfexFundingNetwork = 'ARBITRUM_ONE') {
    return this.banker('POST', '/address/rotate', { query: { network: fundingNetwork(network) } });
  }

  /** GET /withdrawal-addresses — registered crypto withdrawal destinations (`[]` when none). */
  async getWithdrawalAddresses(): Promise<Array<{ id: number; withdraw_address: string; network: QfexFundingNetwork; nickname: string | null; created_at: string }>> {
    const res = await this.banker<{ addresses: [] | null }>('GET', '/withdrawal-addresses');
    return res?.addresses ?? [];
  }

  /** POST /withdraw — crypto withdrawal to a registered address. 200 with an empty body. Not idempotent: reconcile before retrying a timeout. */
  async withdraw(params: QfexWithdrawParams): Promise<{ ok: true }> {
    await this.banker('POST', '/withdraw', { body: buildWithdrawBody(params) });
    return { ok: true };
  }

  /** GET /fiat-address — the account-specific reference to put on a USD bank transfer (`{deposit_message}`). */
  getFiatDepositReference(paymentRail: QfexFiatDepositRail, currency = 'usd'): Promise<{ deposit_message: string }> {
    if (!QFEX_FIAT_DEPOSIT_RAILS.includes(paymentRail)) throw new QfexValidationError(`payment_rail must be one of ${QFEX_FIAT_DEPOSIT_RAILS.join(', ')}`);
    return this.banker('GET', '/fiat-address', { query: { currency, payment_rail: paymentRail } });
  }

  /** POST /bank-account?currency=usd — link a USD withdrawal bank account (deposit_withdraw). Returns `{id}` (201). */
  createBankAccount(params: QfexBankAccountParams): Promise<{ id: string }> {
    return this.banker('POST', '/bank-account', { query: { currency: params.currency ?? 'usd' }, body: buildBankAccountBody(params) });
  }

  /** DELETE /bank-account/{id} — remove a linked bank account. */
  async deleteBankAccount(id: string): Promise<{ ok: true }> {
    if (!QFEX_UUID_RE.test(id)) throw new QfexValidationError(`bank account id must be a UUID, got "${id}"`);
    await this.banker('DELETE', `/bank-account/${encodeURIComponent(id)}`);
    return { ok: true };
  }

  /** POST /fiat-withdraw — USD withdrawal (amount ≥ 10, ach_push | wire) to a linked bank account. Not idempotent. */
  async fiatWithdraw(params: QfexFiatWithdrawParams): Promise<{ ok: true }> {
    await this.banker('POST', '/fiat-withdraw', { body: buildFiatWithdrawBody(params) });
    return { ok: true };
  }

  // ─── Raw ──────────────────────────────────────────────────────────────

  /** Any documented endpoint. Returns the payload with the `$schema` member removed. */
  raw<T = unknown>(method: HttpMethod, path: string, req: QfexRawRequest = {}): Promise<T> {
    return this.send<T>(method, path.startsWith('/') ? path : `/${path}`, req);
  }

  // ─── WebSockets ───────────────────────────────────────────────────────

  /** Authenticated trade WebSocket session (order entry + private streams). Call `connect()` on it. */
  createTradeSession(opts: Partial<QfexTradeSessionOptions> = {}): QfexTradeSession {
    const { apiKey, secretKey } = this.creds;
    if (!apiKey || !secretKey) throw new QfexValidationError('QFEX apiKey and secretKey are required for the trade WebSocket');
    return new QfexTradeSession({
      apiKey,
      secretKey,
      url: this.endpoints.trade,
      accountId: this.accountId,
      builderCode: this.builderCode ?? null,
      ...opts,
    });
  }

  /** Open a trade session, run `fn`, always close the socket afterwards. */
  async withTradeSession<T>(fn: (session: QfexTradeSession) => Promise<T>, opts: Partial<QfexTradeSessionOptions> = {}): Promise<T> {
    const session = this.createTradeSession(opts);
    try {
      await session.connect();
      return await fn(session);
    } finally {
      await session.close();
    }
  }

  /** Public market-data stream (mds). Call `connect()` then `subscribe()`. */
  createMarketStream(opts: Partial<QfexMarketStreamOptions> = {}): QfexMarketStream {
    return new QfexMarketStream({ url: this.endpoints.mds, ...opts });
  }

  // ─── Transport ────────────────────────────────────────────────────────

  private historic(path: string, extra: QueryParams, t: { from: TimeInput; to?: TimeInput }) {
    return this.get<{ data: unknown[] | null; count?: number }>(path, {
      ...extra,
      fromISO: toIsoSeconds(t.from),
      toISO: toIsoSeconds(t.to ?? Date.now()),
    }).then((r) => r.data ?? []);
  }

  private get<T = unknown>(path: string, query?: QueryParams): Promise<T> {
    return this.send<T>('GET', path, { query });
  }

  private privateGet<T = unknown>(path: string, query?: QueryParams): Promise<T> {
    return this.send<T>('GET', path, { query, auth: true });
  }

  private privatePost<T = unknown>(path: string, body: unknown): Promise<T> {
    return this.send<T>('POST', path, { auth: true, body });
  }

  private banker<T = unknown>(method: HttpMethod, path: string, req: Pick<QfexRawRequest, 'query' | 'body'> = {}): Promise<T> {
    return this.send<T>(method, path, { ...req, host: 'banker', auth: true, accountHeader: false });
  }

  /** Build URL + headers for a request (exposed for tests). Signs with a fresh nonce on every call. */
  buildRequest(method: HttpMethod, path: string, req: QfexRawRequest = {}): { url: string; headers: Record<string, string>; body?: string } {
    const host = req.host ?? 'rest';
    const query: QueryParams = { ...req.query };
    if (host === 'rest' && this.opts.apiVersion) query.api_version = this.opts.apiVersion;
    const qs = buildQuery(query);
    const url = `${host === 'banker' ? this.endpoints.banker : this.endpoints.rest}${path}${qs ? `?${qs}` : ''}`;
    const headers: Record<string, string> = {};
    if (req.auth) {
      const { apiKey, secretKey } = this.creds;
      if (!apiKey || !secretKey) throw new QfexValidationError('QFEX apiKey and secretKey are required for private endpoints');
      Object.assign(headers, qfexRestHeaders(apiKey, secretKey, { accountId: req.accountHeader === false ? undefined : this.accountId }));
    }
    let body: string | undefined;
    if (req.body !== undefined) {
      body = typeof req.body === 'string' ? req.body : stringifyWire(req.body);
      headers['Content-Type'] = 'application/json';
    } else if (method !== 'GET' && method !== 'DELETE') {
      // POSTs without a documented body send JSON `{}`.
      body = '{}';
      headers['Content-Type'] = 'application/json';
    }
    return { url, headers, body };
  }

  private async send<T>(method: HttpMethod, path: string, req: QfexRawRequest = {}): Promise<T> {
    const retries = method === 'GET' ? (this.opts.getRetries ?? 2) : 0;
    for (let attempt = 0; ; attempt++) {
      const { url, headers, body } = this.buildRequest(method, path, req);
      try {
        const data = await request<T>(url, { method, headers, body, timeoutMs: this.opts.timeoutMs, responseType: req.responseType });
        return req.responseType === 'text' ? data : stripSchema(data);
      } catch (err) {
        if (attempt < retries && isRetryable(err)) {
          await sleep(300 * 3 ** attempt);
          continue;
        }
        throw toQfexError(err);
      }
    }
  }
}

// ─── Helpers (exported for tests) ──────────────────────────────────────────────

/** Drop zero-quantity levels (REST pads every tick) and sort bids desc / asks asc. */
export function cleanOrderbook(book: QfexOrderbook): { ticker_id: string; timestamp: number; bids: [string, string][]; asks: [string, string][] } {
  const keep = (levels: [string, string][] | null) => (levels ?? []).filter((l) => !new Decimal(l[1]).isZero());
  return {
    ticker_id: book.ticker_id,
    timestamp: book.timestamp,
    bids: keep(book.bids).sort((a, b) => new Decimal(b[0]).comparedTo(a[0])),
    asks: keep(book.asks).sort((a, b) => new Decimal(a[0]).comparedTo(b[0])),
  };
}

export function buildTransferQuery(p: QfexTransferParams): QueryParams {
  if (!p.srcAccountId || !p.dstAccountId) throw new QfexValidationError('source and destination account ids are required');
  if (p.srcAccountId === p.dstAccountId) throw new QfexValidationError('source and destination accounts must differ');
  return { src_account_id: p.srcAccountId, dst_account_id: p.dstAccountId };
}

export function buildWithdrawBody(p: QfexWithdrawParams): Record<string, unknown> {
  if (!p.address) throw new QfexValidationError('address is required');
  if (p.network !== 'ARBITRUM_ONE' && p.network !== 'TRON') throw new QfexValidationError('network must be ARBITRUM_ONE or TRON');
  const amount = positiveAmount(p.amount, 'amount');
  if (new Decimal(amount.value).lt(1)) throw new QfexValidationError('withdrawal amount must be >= 1');
  return { amount, address: p.address, network: p.network };
}

function fundingNetwork(n: string): QfexFundingNetwork {
  if (!QFEX_FUNDING_NETWORKS.includes(n as QfexFundingNetwork)) throw new QfexValidationError(`network must be ${QFEX_FUNDING_NETWORKS.join(' or ')}`);
  return n as QfexFundingNetwork;
}

/** `POST /bank-account` body: camelCase → documented snake_case fields, validated per the guide. */
export function buildBankAccountBody(p: QfexBankAccountParams): Record<string, string> {
  const required: Array<[string, string | undefined]> = [
    ['first_name', p.firstName],
    ['last_name', p.lastName],
    ['routing_number', p.routingNumber],
    ['bank_name', p.bankName],
    ['account_number', p.accountNumber],
    ['street_line_1', p.streetLine1],
    ['country', p.country],
    ['city', p.city],
    ['postal_code', p.postalCode],
  ];
  for (const [name, v] of required) if (!v || !String(v).trim()) throw new QfexValidationError(`${name} is required`);
  if (!QFEX_BANK_ACCOUNT_TYPES.includes(p.type)) throw new QfexValidationError(`type must be ${QFEX_BANK_ACCOUNT_TYPES.join(' or ')}`);
  const country = p.country.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(country)) throw new QfexValidationError('country must be an ISO 3166-1 alpha-3 code (e.g. USA)');
  if (country === 'USA' && !p.state) throw new QfexValidationError('state is required for US addresses');
  if (!/\d/.test(p.streetLine1)) throw new QfexValidationError('street_line_1 must include a street number');
  const body: Record<string, string> = {
    first_name: p.firstName,
    last_name: p.lastName,
    routing_number: p.routingNumber,
    bank_name: p.bankName,
    account_number: p.accountNumber,
    type: p.type,
    street_line_1: p.streetLine1,
  };
  if (p.streetLine2) body.street_line_2 = p.streetLine2;
  body.country = country;
  if (p.state) body.state = p.state;
  body.city = p.city;
  body.postal_code = p.postalCode;
  return body;
}

/** `POST /fiat-withdraw` body. */
export function buildFiatWithdrawBody(p: QfexFiatWithdrawParams): Record<string, unknown> {
  const amount = positiveAmount(p.amount, 'amount');
  if (new Decimal(amount.value).lt(10)) throw new QfexValidationError('USD withdrawal amount must be >= 10');
  if (!QFEX_FIAT_WITHDRAW_RAILS.includes(p.paymentRail)) throw new QfexValidationError(`payment_rail must be ${QFEX_FIAT_WITHDRAW_RAILS.join(' or ')}`);
  if (!QFEX_UUID_RE.test(p.bankAccountId ?? '')) throw new QfexValidationError('account_id must be the bank-account UUID returned by POST /bank-account');
  return { amount, currency: p.currency ?? 'usd', payment_rail: p.paymentRail, account_id: p.bankAccountId };
}

/** Query for `/builder/fills` and `/builder/user-volume` (limit 1–500, cursor ≤ 1024 chars). */
export function buildBuilderReportQuery(q: QfexBuilderReportQuery): QueryParams {
  if (!q.start || !q.end) throw new QfexValidationError('start and end (RFC 3339) are required');
  if (q.limit !== undefined && (!Number.isInteger(q.limit) || q.limit < 1 || q.limit > 500)) throw new QfexValidationError('limit must be an integer 1-500');
  if (q.userId !== undefined && !QFEX_UUID_RE.test(q.userId)) throw new QfexValidationError('user_id must be a UUID');
  if (q.cursor !== undefined && q.cursor.length > 1024) throw new QfexValidationError('cursor is limited to 1024 characters');
  return { start: q.start, end: q.end, user_id: q.userId, limit: q.limit, cursor: q.cursor };
}

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const HOSTNAME_RE = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

/** Query for `GET /builder/web3/message` (patterns from the OpenAPI spec). */
export function buildBuilderWalletMessageQuery(p: { address: string; builderCode: string; domain?: string }): QueryParams {
  if (!EVM_ADDRESS_RE.test(p.address)) throw new QfexValidationError('address must be a 0x-prefixed 20-byte hex address');
  if (!QFEX_UUID_RE.test(p.builderCode)) throw new QfexValidationError('builder_code must be a UUID');
  if (p.domain !== undefined && (p.domain.length > 253 || !HOSTNAME_RE.test(p.domain))) {
    throw new QfexValidationError('domain must be a bare hostname (no scheme, path, port or credentials)');
  }
  return { domain: p.domain, address: p.address, builder_code: p.builderCode };
}

/** Body for `POST /builder/web3/api-key`: the SIWE message (64–20480 chars, unchanged) and its 65-byte signature. */
export function buildBuilderWalletKeyBody(p: { message: string; signature: string }): { message: string; signature: string } {
  if (typeof p.message !== 'string' || p.message.length < 64 || p.message.length > 20480) {
    throw new QfexValidationError('message must be the unchanged wallet message (64-20480 characters)');
  }
  if (!/^0x[0-9a-fA-F]{130}$/.test(p.signature ?? '')) throw new QfexValidationError('signature must be a 0x-prefixed 65-byte hex signature');
  return { message: p.message, signature: p.signature };
}

export function buildBuilderCodeBody(p: { qfexFeeShareBps: number; builderFeeShareBps: number }): Record<string, number> {
  const { qfexFeeShareBps: q, builderFeeShareBps: b } = p;
  if (!Number.isInteger(q) || q < 5000 || q > 10000) throw new QfexValidationError('qfex_fee_share_bps must be an integer 5000-10000');
  if (!Number.isInteger(b) || b < 0 || b > 5000) throw new QfexValidationError('builder_fee_share_bps must be an integer 0-5000');
  if (q + b > 10000) throw new QfexValidationError('qfex + builder fee shares must be <= 10000 bps');
  return { qfex_fee_share_bps: q, builder_fee_share_bps: b };
}

function positiveAmount(v: Decimalish, name: string) {
  const s = String(v).trim();
  if (!/^\d+(\.\d+)?$/.test(s) || new Decimal(s).lte(0)) throw new QfexValidationError(`${name} must be a positive decimal, got "${v}"`);
  return num(s);
}

function stripSchema<T>(data: T): T {
  if (data && typeof data === 'object' && !Array.isArray(data) && '$schema' in (data as object)) {
    const { $schema: _drop, ...rest } = data as Record<string, unknown>;
    return rest as T;
  }
  return data;
}

function isRetryable(err: unknown): boolean {
  if (err instanceof HttpError) return RETRYABLE_STATUS.has(err.status);
  return err instanceof Error && /^(Network error|Request timed out)/.test(err.message);
}

function isNoBalanceError(err: unknown): boolean {
  if (err instanceof ExchangeError) return err.code === 500 && err.message.includes(QFEX_NO_BALANCE_DETAIL);
  if (err instanceof HttpError) return err.status === 500 && JSON.stringify(err.body ?? '').includes(QFEX_NO_BALANCE_DETAIL);
  return false;
}

/**
 * problem+json `{title,status,detail,errors}` → ExchangeError (code = HTTP status).
 * 401/403 stay HttpError so the CLI prints the credentials hint (401 bodies are plain text, e.g. "invalid HMAC signature").
 */
export function toQfexError(err: unknown): unknown {
  if (!(err instanceof HttpError) || err.status === 401 || err.status === 403) return err;
  let body = err.body as { title?: string; detail?: string; status?: number; errors?: unknown[] } | string | null;
  if (typeof body === 'string' && body.trimStart().startsWith('{')) {
    // text responses (CSV exports) still carry problem+json error bodies
    try {
      body = JSON.parse(body);
    } catch {
      /* keep the text */
    }
  }
  if (body && typeof body === 'object' && (body.detail || body.title)) {
    const detail = body.detail ?? body.title ?? 'request failed';
    const extra = Array.isArray(body.errors) && body.errors.length ? ` ${JSON.stringify(body.errors)}` : '';
    return new ExchangeError(QFEX_ID, body.status ?? err.status, `${detail}${extra}`, body, err.status);
  }
  return err;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
