import type { KeyObject } from 'crypto';
import Decimal from 'decimal.js';
import { buildQuery, HttpError, requestRaw, type HttpMethod, type QueryParams } from '../../core/http';
import { ExchangeError } from '../../core/errors';
import {
  CLIENT_ORDER_ID_PATTERN,
  DECIMAL_PATTERN,
  VARIATIONAL_API_URLS,
  VARIATIONAL_STATS_URL,
  type VariationalEnv,
} from './constants';
import { parseSeed, privateKeyFromSeed, publicKeyFromPrivate, signRequest } from './signing';
import { hideFromInspection } from '../../core/inspect';
import type {
  Account,
  ApiStatusResponse,
  CanceledOrders,
  ChildOrderBody,
  ChildOrderSize,
  ErrorBody,
  Fill,
  Instrument,
  Order,
  Page,
  PlacedOrders,
  PlaceOrderBody,
  PlatformStats,
  Position,
  PricePrecision,
  RateLimitState,
  Side,
  StatsListingV1,
  Ticker,
  TriggerBy,
} from './types';

/**
 * Variational Omni client.
 *
 * - Omni API (early access, REST, `/v1`): every route — market data included — needs an Ed25519-signed request
 *   (see signing.ts). Keys are created in the Omni web app with scope `read` or `read`+`trade`; a key belongs to one
 *   deployment (`mainnet` or `testnet`), whose name is part of the signed string.
 *   Docs: https://docs.variational.io/api-documentation/overview · https://docs.variational.io/api-specification/authentication
 * - Legacy public read API: `GET /metadata/v2/stats` (and the v1 `/metadata/stats`), no auth.
 *   Docs: https://docs.variational.io/technical-documentation/api
 *
 * Non-2xx Omni responses carry `{ error_code, error_message, ... }` and are thrown as
 * `ExchangeError('variational', error_code, error_message, body)`.
 */

export const VARIATIONAL_EXCHANGE = 'variational';

export interface VariationalCredentials {
  /** Public key / key id: `0x` + 64 hex. Optional — derived from `apiSecret` when absent, verified when given. */
  apiKey?: string;
  /** Private key: 32-byte Ed25519 seed in hex (optional `0x`). */
  apiSecret?: string;
}

export interface VariationalClientOptions {
  /** Deployment the key is registered in; also the signed environment name. Default `mainnet`. */
  env?: VariationalEnv;
  /** Override the Omni API host (the signed environment name still comes from `env`). */
  baseUrl?: string;
  /** Override the legacy stats host. */
  statsBaseUrl?: string;
  /** Milliseconds added to the local clock for `x-request-timestamp-ms` (server accepts −5000…+1000 ms). */
  timeOffsetMs?: number;
  /**
   * On `timestamp_out_of_window`, correct the clock offset from the error's `server_time_ms` and re-sign once.
   * Safe for writes: an authentication refusal means nothing was processed. Default true.
   */
  autoClockSync?: boolean;
  timeoutMs?: number;
}

export interface SignedRequestOptions {
  /** Object → encoded with buildQuery(); string → used verbatim (without leading `?`). */
  query?: QueryParams | string;
  /** Object → JSON.stringify once; string → sent verbatim. The signature covers these exact bytes. */
  body?: unknown;
  /** Default true. `false` sends the request without auth headers. */
  signed?: boolean;
}

export interface ListPageParams {
  symbol?: string;
  /** Epoch ms, inclusive. */
  start?: number;
  /** Epoch ms, inclusive; not earlier than `start`. */
  end?: number;
  /** 1–500, default 100. */
  limit?: number;
  /** `next` (older) or `prev` (newer) token from the previous page, with the same filters. */
  cursor?: string;
}

/** Attached take-profit / stop-loss of a market or limit order. */
export interface ChildOrderParams {
  triggerPrice: string;
  triggerBy: TriggerBy;
  /** Fraction of the mark price (`"0.01"` = 1%); `null` = no cap. Required by the API. */
  maxSlippage: string | null;
  /** `parent` (default): the parent's size. `position`: full position size at trigger time. */
  size?: ChildOrderSize;
}

/** `POST /v1/orders` parameters (camelCase); see buildPlaceOrderBody for the native body. */
export interface VariationalPlaceOrderParams {
  type: 'market' | 'limit' | 'take_profit' | 'stop_loss';
  symbol: string;
  side: Side;
  /** Base units, multiple of the instrument's `size_step`. `take_profit`/`stop_loss` also accept `"position"`. */
  size: string;
  /** `limit` only. */
  price?: string;
  /** `take_profit` / `stop_loss` only. */
  triggerPrice?: string;
  /** Required for every type except `market`. */
  triggerBy?: TriggerBy;
  /** Required. Fraction of mark price, 0 < x <= 1. `null` (no cap) is allowed except on `market`. */
  maxSlippage: string | null;
  /** `market` / `limit` only (take-profit and stop-loss are always reduce-only). */
  reduceOnly?: boolean;
  /** 1–36 of `[A-Za-z0-9_:-]`, unique per account forever. Reuse it when retrying a placement. */
  clientOrderId?: string;
  /** `market` / `limit` only. */
  takeProfit?: ChildOrderParams;
  /** `market` / `limit` only. */
  stopLoss?: ChildOrderParams;
}

export class VariationalClient {
  readonly env: VariationalEnv;
  readonly baseUrl: string;
  readonly statsBaseUrl: string;
  /** Current clock correction in ms (updated by autoClockSync). */
  timeOffsetMs: number;
  /** Budget from the latest successful Omni API response (`X-RateLimit-*`). */
  rateLimit: RateLimitState = {};

  private readonly autoClockSync: boolean;
  private readonly timeoutMs?: number;
  private key?: KeyObject;
  private keyId?: string;

  constructor(
    private readonly creds: VariationalCredentials = {},
    opts: VariationalClientOptions = {},
  ) {
    hideFromInspection(this, 'creds', 'key'); // not listed by console.log / JSON.stringify
    this.env = opts.env ?? 'mainnet';
    if (!VARIATIONAL_API_URLS[this.env]) throw new Error(`Variational env must be mainnet or testnet, got "${this.env}"`);
    this.baseUrl = (opts.baseUrl ?? VARIATIONAL_API_URLS[this.env]).replace(/\/+$/, '');
    this.statsBaseUrl = (opts.statsBaseUrl ?? VARIATIONAL_STATS_URL).replace(/\/+$/, '');
    this.timeOffsetMs = opts.timeOffsetMs ?? 0;
    this.autoClockSync = opts.autoClockSync ?? true;
    this.timeoutMs = opts.timeoutMs;
  }

  // ─── Legacy public read API (no auth) ─────────────────────────────────

  /** GET /metadata/v2/stats — platform metrics plus per-listing price, volume, OI, funding and indicative quotes. */
  getStats(): Promise<PlatformStats> {
    return this.publicGet('/metadata/v2/stats');
  }

  /** GET /metadata/stats — legacy v1 shape (unsuffixed tickers, placeholder funding for swaps). Prefer getStats(). */
  getStatsV1(): Promise<PlatformStats<StatsListingV1>> {
    return this.publicGet('/metadata/stats');
  }

  // ─── API information ──────────────────────────────────────────────────

  /** GET /v1/openapi.json — the OpenAPI 3.1 document of the deployment. */
  getOpenApiDocument(): Promise<Record<string, unknown>> {
    return this.request('GET', '/v1/openapi.json');
  }

  /** GET /v1/status — `ok`, `cancel_only` or `maintenance`. */
  getStatus(): Promise<ApiStatusResponse> {
    return this.request('GET', '/v1/status');
  }

  // ─── Instruments & tickers ────────────────────────────────────────────

  /** GET /v1/instruments — every instrument with its order rules, sorted by symbol. */
  listInstruments(): Promise<Page<Instrument>> {
    return this.request('GET', '/v1/instruments');
  }

  /** GET /v1/instruments/{symbol} — symbol is case-insensitive, e.g. `BTC-PERP`. */
  getInstrument(symbol: string): Promise<Instrument> {
    return this.request('GET', `/v1/instruments/${pathSegment(symbol)}`);
  }

  /** GET /v1/tickers — latest mark and index price of every instrument. */
  listTickers(): Promise<Page<Ticker>> {
    return this.request('GET', '/v1/tickers');
  }

  /** GET /v1/tickers/{symbol} */
  getTicker(symbol: string): Promise<Ticker> {
    return this.request('GET', `/v1/tickers/${pathSegment(symbol)}`);
  }

  // ─── Account & positions ──────────────────────────────────────────────

  /** GET /v1/account — equity, unrealized PnL and margin usage (cross + per isolated market). */
  getAccount(): Promise<Account> {
    return this.request('GET', '/v1/account');
  }

  /** GET /v1/positions — open positions, sorted by symbol. */
  listPositions(): Promise<Page<Position>> {
    return this.request('GET', '/v1/positions');
  }

  /** GET /v1/positions/{symbol} — zero-size position (with margin mode) when flat. */
  getPosition(symbol: string): Promise<Position> {
    return this.request('GET', `/v1/positions/${pathSegment(symbol)}`);
  }

  // ─── Orders ───────────────────────────────────────────────────────────

  /**
   * GET /v1/orders — queued/open/untriggered orders, newest first. Filter by `symbol`, or pass `clientOrderId`
   * to fetch that one order in any status (the two filters cannot be combined).
   */
  listOrders(params: { symbol?: string; clientOrderId?: string } = {}): Promise<Page<Order>> {
    if (params.symbol && params.clientOrderId) throw new Error('listOrders: symbol and clientOrderId cannot be combined');
    return this.request('GET', '/v1/orders', { query: { symbol: params.symbol, client_order_id: params.clientOrderId } });
  }

  /** GET /v1/orders/{order_id} — one order by id, whatever its status. */
  getOrder(orderId: string): Promise<Order> {
    return this.request('GET', `/v1/orders/${pathSegment(orderId)}`);
  }

  /** GET /v1/orders/history — orders in every status, newest first, paginated. */
  listOrderHistory(params: ListPageParams = {}): Promise<Page<Order>> {
    return this.request('GET', '/v1/orders/history', { query: pageQuery(params) });
  }

  /**
   * POST /v1/orders — `trade` scope. 202 = accepted, not filled: follow up with getOrder / listOrders({clientOrderId}).
   * Accepts camelCase params or an already-built native body.
   */
  placeOrder(params: VariationalPlaceOrderParams | PlaceOrderBody): Promise<PlacedOrders> {
    const body = isNativeBody(params) ? params : buildPlaceOrderBody(params);
    return this.request('POST', '/v1/orders', { body });
  }

  /** DELETE /v1/orders — cancel exactly one order by `orderId` or `clientOrderId`. `trade` scope. */
  cancelOrder(params: { orderId?: string; clientOrderId?: string }): Promise<Order> {
    if (!params.orderId === !params.clientOrderId) throw new Error('cancelOrder needs exactly one of orderId or clientOrderId');
    return this.request('DELETE', '/v1/orders', { query: { order_id: params.orderId, client_order_id: params.clientOrderId } });
  }

  /** DELETE /v1/orders/batch — cancel every cancelable order (`all: true`) or those on one `symbol`. `trade` scope. */
  cancelAllOrders(params: { all?: boolean; symbol?: string }): Promise<CanceledOrders> {
    if (!params.all === !params.symbol) throw new Error('cancelAllOrders needs exactly one of all=true or symbol');
    return this.request('DELETE', '/v1/orders/batch', { query: { all: params.all ? true : undefined, symbol: params.symbol } });
  }

  // ─── Fills ────────────────────────────────────────────────────────────

  /**
   * GET /v1/fills — confirmed trades (incl. liquidations), newest first, paginated.
   * To follow new fills, poll with `start` 10 s before the newest `created_at` you hold and skip known `trade_id`s.
   */
  listFills(params: ListPageParams = {}): Promise<Page<Fill>> {
    return this.request('GET', '/v1/fills', { query: pageQuery(params) });
  }

  // ─── Transport ────────────────────────────────────────────────────────

  /** The key id sent in `x-variational-key` (derived from the private key when not configured). */
  publicKey(): string {
    this.loadKey();
    return this.keyId!;
  }

  /**
   * Build the exact path+query and body bytes and the auth headers for a request. Exposed for tests and `raw`.
   * Path and query are signed exactly as they go on the request line.
   */
  prepare(method: HttpMethod, path: string, opts: SignedRequestOptions = {}, timestampMs = Date.now() + this.timeOffsetMs) {
    const qs = opts.query === undefined ? '' : typeof opts.query === 'string' ? opts.query.replace(/^\?/, '') : buildQuery(opts.query);
    const pathAndQuery = requestTarget(path, qs);
    const body = opts.body === undefined || opts.body === null ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    let headers: Record<string, string> = {};
    if (opts.signed !== false) {
      const key = this.loadKey();
      headers = { ...signRequest({ key, publicKey: this.keyId!, environment: this.env, method, pathAndQuery, body: body ?? '', timestampMs }) };
    }
    return { url: `${this.baseUrl}${pathAndQuery}`, pathAndQuery, body, headers };
  }

  /** Send a request to the Omni API (signed unless `signed: false`) and return the parsed body. */
  async request<T = unknown>(method: HttpMethod, path: string, opts: SignedRequestOptions = {}): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const req = this.prepare(method, path, opts);
      try {
        const res = await requestRaw<T>(req.url, { method, headers: req.headers, body: req.body, timeoutMs: this.timeoutMs });
        this.rateLimit = readRateLimit(res.headers);
        return res.data;
      } catch (err) {
        if (err instanceof HttpError && err.headers) {
          const rl = readRateLimit(err.headers);
          if (rl.limit !== undefined || rl.remaining !== undefined) this.rateLimit = rl;
        }
        const body = errorBody(err);
        if (
          body?.error_code === 'timestamp_out_of_window' &&
          typeof body.server_time_ms === 'number' &&
          this.autoClockSync &&
          opts.signed !== false &&
          attempt === 0
        ) {
          this.timeOffsetMs = body.server_time_ms - Date.now();
          continue;
        }
        throw toExchangeError(err);
      }
    }
  }

  /** Unsigned GET against the legacy stats host. */
  async publicGet<T = unknown>(path: string, query?: QueryParams): Promise<T> {
    try {
      const res = await requestRaw<T>(`${this.statsBaseUrl}${path}`, { query, timeoutMs: this.timeoutMs });
      return res.data;
    } catch (err) {
      throw toExchangeError(err);
    }
  }

  private loadKey(): KeyObject {
    if (this.key) return this.key;
    if (!this.creds.apiSecret) {
      throw new ExchangeError(VARIATIONAL_EXCHANGE, undefined, 'apiSecret (Ed25519 private key) is required for signed requests');
    }
    const key = privateKeyFromSeed(parseSeed(this.creds.apiSecret));
    const derived = publicKeyFromPrivate(key);
    const configured = this.creds.apiKey?.trim();
    if (configured && configured.toLowerCase() !== derived) {
      throw new ExchangeError(
        VARIATIONAL_EXCHANGE,
        undefined,
        `apiKey ${configured} does not match the public key of apiSecret (${derived})`,
      );
    }
    this.key = key;
    this.keyId = configured ?? derived;
    return key;
  }
}

// ─── Pure helpers (exported for tests and library users) ────────────────

/**
 * camelCase order params → native `POST /v1/orders` body. Only fields defined for the order type are emitted
 * (the API rejects unknown fields); a field given for a type that does not accept it throws instead of being dropped.
 */
export function buildPlaceOrderBody(p: VariationalPlaceOrderParams): PlaceOrderBody {
  const fail = (msg: string): never => {
    throw new Error(`invalid ${p.type} order: ${msg}`);
  };
  const dec = (v: string | undefined | null, name: string, allowPosition = false): string => {
    if (v === undefined || v === null || v === '') return fail(`${name} is required`);
    if (allowPosition && v === 'position') return v;
    if (!DECIMAL_PATTERN.test(v)) fail(`${name} must be a plain decimal string with at most 12 decimals, got "${v}"`);
    return v;
  };
  /** `size`: positive multiple of the instrument's size_step (spec PlaceMarketOrder/PlaceLimitOrder `size`). */
  const size = (v: string | undefined, allowPosition = false): string => {
    const out = dec(v, 'size', allowPosition);
    if (out !== 'position' && !new Decimal(out).gt(0)) fail(`size must be positive, got "${out}"`);
    return out;
  };
  const slippage = (v: string | null | undefined, name: string, nullable: boolean): string | null => {
    if (v === undefined) return fail(`${name} is required${nullable ? ' (null for no cap)' : ''}`);
    if (v === null) return nullable ? null : fail(`${name} may not be null`);
    dec(v, name);
    const d = new Decimal(v);
    if (!(d.gt(0) && d.lte(1))) fail(`${name} must be > 0 and <= 1 (fraction of mark price), got "${v}"`);
    return v;
  };
  const child = (c: ChildOrderParams | undefined, name: string): ChildOrderBody | undefined => {
    if (!c) return undefined;
    const out: ChildOrderBody = {
      trigger_price: dec(c.triggerPrice, `${name}.triggerPrice`),
      trigger_by: c.triggerBy ?? fail(`${name}.triggerBy is required`),
      max_slippage: slippage(c.maxSlippage, `${name}.maxSlippage`, true),
    };
    if (c.size !== undefined) out.size = c.size;
    return out;
  };
  const reject = (field: keyof VariationalPlaceOrderParams, why: string) => {
    if (p[field] !== undefined) fail(`${field} is not accepted (${why})`);
  };
  if (!p.symbol) fail('symbol is required');
  if (p.side !== 'buy' && p.side !== 'sell') fail(`side must be buy or sell`);
  if (p.clientOrderId !== undefined && !CLIENT_ORDER_ID_PATTERN.test(p.clientOrderId)) {
    fail('clientOrderId must be 1-36 letters, digits, "_", ":" or "-"');
  }
  const common = { symbol: p.symbol, side: p.side, ...(p.clientOrderId !== undefined ? { client_order_id: p.clientOrderId } : {}) };
  const attach = <T extends object>(o: T) => {
    const tp = child(p.takeProfit, 'takeProfit');
    const sl = child(p.stopLoss, 'stopLoss');
    return { ...o, ...(p.reduceOnly !== undefined ? { reduce_only: p.reduceOnly } : {}), ...(tp ? { take_profit: tp } : {}), ...(sl ? { stop_loss: sl } : {}) };
  };

  switch (p.type) {
    case 'market':
      reject('price', 'limit only');
      reject('triggerPrice', 'take_profit/stop_loss only');
      reject('triggerBy', 'not used by market orders');
      return attach({ type: 'market' as const, ...common, size: size(p.size), max_slippage: slippage(p.maxSlippage, 'maxSlippage', false) as string });
    case 'limit':
      reject('triggerPrice', 'take_profit/stop_loss only');
      return attach({
        type: 'limit' as const,
        ...common,
        size: size(p.size),
        price: dec(p.price, 'price'),
        trigger_by: p.triggerBy ?? fail('triggerBy is required (mark | quote)'),
        max_slippage: slippage(p.maxSlippage, 'maxSlippage', true),
      });
    case 'take_profit':
    case 'stop_loss':
      reject('price', 'limit only');
      reject('reduceOnly', 'take-profit and stop-loss are always reduce-only');
      reject('takeProfit', 'market/limit only');
      reject('stopLoss', 'market/limit only');
      return {
        type: p.type,
        ...common,
        size: size(p.size, true),
        trigger_price: dec(p.triggerPrice, 'triggerPrice'),
        trigger_by: p.triggerBy ?? fail('triggerBy is required (mark | quote)'),
        max_slippage: slippage(p.maxSlippage, 'maxSlippage', true),
      };
    default:
      return fail(`type must be market, limit, take_profit or stop_loss`);
  }
}

/**
 * Whether `price` satisfies an instrument's `price_precision` (otherwise the API answers `invalid_price_increment`):
 * prices >= 1 may always use `min_decimal_figures` decimals, and beyond that at most `max_significant_figures`
 * significant digits; prices < 1 may have at most `max_decimal_only_figures` significant digits.
 * Trailing decimal zeros are ignored.
 */
export function priceMeetsPrecision(price: string, precision: PricePrecision): boolean {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(price.trim());
  if (!m) return false;
  const int = m[1].replace(/^0+/, '');
  const frac = (m[2] ?? '').replace(/0+$/, '');
  if (int === '') {
    return frac.replace(/^0+/, '').length <= precision.max_decimal_only_figures;
  }
  if (frac.length <= precision.min_decimal_figures) return true;
  return (int + frac).length <= precision.max_significant_figures;
}

/** Native bodies always carry `max_slippage`; camelCase params carry `maxSlippage`. */
function isNativeBody(p: VariationalPlaceOrderParams | PlaceOrderBody): p is PlaceOrderBody {
  return 'max_slippage' in p;
}

/**
 * The request target exactly as fetch puts it on the request line (WHATWG URL serialisation: dot segments resolved,
 * spaces and other unsafe characters percent-encoded, fragment dropped, no empty `?`). The signature covers these
 * bytes, so a hand-written `raw` path cannot sign one string and send another.
 */
export function requestTarget(path: string, query = ''): string {
  const joined = query ? `${path}${path.includes('?') ? '&' : '?'}${query}` : path;
  const u = new URL(`/${joined.replace(/^\/+/, '')}`, 'http://omni.invalid');
  return u.pathname + u.search;
}

function pathSegment(v: string): string {
  if (!v) throw new Error('path parameter must not be empty');
  return encodeURIComponent(v);
}

function pageQuery(p: ListPageParams): QueryParams {
  return { symbol: p.symbol, start: p.start, end: p.end, limit: p.limit, cursor: p.cursor };
}

function readRateLimit(h: Headers): RateLimitState {
  const n = (name: string) => {
    const v = h.get(name);
    return v === null || v === '' || Number.isNaN(Number(v)) ? undefined : Number(v);
  };
  return { limit: n('x-ratelimit-limit'), remaining: n('x-ratelimit-remaining'), reset: n('x-ratelimit-reset') };
}

function errorBody(err: unknown): ErrorBody | undefined {
  if (!(err instanceof HttpError)) return undefined;
  const b = err.body as Partial<ErrorBody> | null;
  return b && typeof b === 'object' && typeof b.error_code === 'string' ? (b as ErrorBody) : undefined;
}

/** `{error_code, error_message}` bodies (Omni API) and the stats host's 429 body → ExchangeError; anything else unchanged. */
export function toExchangeError(err: unknown): unknown {
  if (!(err instanceof HttpError)) return err;
  const body = errorBody(err);
  if (body) {
    let msg = body.error_message || body.error_code;
    if (body.error_fields?.length) msg += ` (${body.error_fields.map((f) => `${f.field}: ${f.code}`).join(', ')})`;
    if (body.retry_after_ms != null) msg += ` — retry after ${body.retry_after_ms} ms`;
    const e = new ExchangeError(VARIATIONAL_EXCHANGE, body.error_code, `${msg} [HTTP ${err.status}]`, body, err.status);
    // `retryAfter` (whole seconds) is what the CLI's rate-limit hint reads; the docs give milliseconds.
    if (typeof body.retry_after_ms === 'number') Object.assign(e, { retryAfter: Math.ceil(body.retry_after_ms / 1000) });
    return e;
  }
  const legacy = err.body as { retry_after_seconds?: number } | null;
  if (err.status === 429 && legacy && typeof legacy === 'object' && legacy.retry_after_seconds !== undefined) {
    const e = new ExchangeError(VARIATIONAL_EXCHANGE, 'rate_limited', `rate limited — retry after ${legacy.retry_after_seconds} s [HTTP 429]`, legacy, 429);
    return Object.assign(e, { retryAfter: legacy.retry_after_seconds });
  }
  return err;
}
