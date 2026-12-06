import { ExchangeError } from '../../core/errors';
import { HttpError, requestRaw, type HttpMethod } from '../../core/http';
import { binanceHosts, type BinanceEnv, type BinanceHosts } from './constants';
import { parseJsonLossless } from './lossless-json';
import { BinanceSigner, encodeParams, signQuery, signQueryAndBody, type BinanceParams } from './signing';
import { hideFromInspection } from '../../core/inspect';

/**
 * Shared REST transport for every Binance product client.
 *
 * Security types (from the docs):
 *   NONE                    public, no headers
 *   USER_STREAM/MARKET_DATA API key header `X-MBX-APIKEY` only            → `keyed()`
 *   TRADE/USER_DATA         API key header + `timestamp` (+`recvWindow`) + `signature` → `signed()`
 *
 * Every parameter of a signed request goes into the query string (allowed for GET/POST/PUT/DELETE), so the
 * signature covers exactly the bytes sent.
 */

export interface BinanceCredentials {
  apiKey?: string;
  /** HMAC secret key. */
  secretKey?: string;
  /** PKCS#8 PEM private key (RSA or Ed25519 API keys). Takes precedence over `secretKey`. */
  privateKey?: string;
  privateKeyPassphrase?: string;
  /** Pre-built signer (shared between product clients). */
  signer?: BinanceSigner;
}

export interface BinanceClientOptions {
  /** prod (default) | testnet | demo — selects hosts. */
  env?: BinanceEnv;
  /** Override the REST base URL of this client. */
  baseUrl?: string;
  /** `recvWindow` (ms) added to signed requests when the caller doesn't pass one. Server default 5000, max 60000. */
  recvWindow?: number;
  /** Fetch server time once before the first signed request and offset timestamps by the difference. */
  autoSyncTime?: boolean;
  /** Fixed offset (ms) added to the local clock for `timestamp`. */
  timeOffsetMs?: number;
  /** Clock override (tests). */
  now?: () => number;
  timeoutMs?: number;
}

export type BinanceSecurity = 'NONE' | 'KEY' | 'SIGNED';

/** ExchangeError with the HTTP status (429 rate limit, 418 IP ban, 5xx unknown execution status, …). */
export class BinanceApiError extends ExchangeError {
  constructor(code: number | string | undefined, message: string, status: number | undefined, data?: unknown) {
    super('binance', code, message, data, status);
    this.name = 'BinanceApiError';
  }
}

const RATE_LIMIT_HEADER = /^x-(mbx|sapi)-(used|order)-/i;

export abstract class BinanceRestBase {
  readonly baseUrl: string;
  readonly env: BinanceEnv;
  readonly hosts: BinanceHosts;
  /** Offset (ms) applied to `timestamp`; set by `syncTime()` or `timeOffsetMs`. */
  timeOffsetMs: number;
  /** Rate-limit headers of the last response (`x-mbx-used-weight-1m`, `x-mbx-order-count-10s`, `x-sapi-used-ip-weight-1m`, …). */
  lastRateLimit: Record<string, string> = {};
  protected readonly signer?: BinanceSigner;
  /** Set by wallet / sub-account clients: /sapi exists only on the production spot host. */
  protected readonly sapiOnly: boolean = false;
  /**
   * Responses are parsed keeping integers beyond 2^53 exact, as strings (smaller ones stay numbers). Option order ids
   * are that large today; an id of any other product that grows past it must not be rounded either — a cancel by a
   * rounded id is a cancel of another order, or of none.
   */
  protected readonly losslessInts: boolean = true;
  private synced = false;

  constructor(
    protected readonly creds: BinanceCredentials,
    protected readonly opts: BinanceClientOptions,
    defaultBaseUrl: (hosts: BinanceHosts) => string,
    /** Path of this API's server-time endpoint (for `syncTime`). */
    protected readonly timePath: string,
  ) {
    hideFromInspection(this, 'creds', 'signer'); // not listed by console.log / JSON.stringify
    this.env = opts.env ?? 'prod';
    this.hosts = binanceHosts(this.env);
    this.baseUrl = (opts.baseUrl ?? defaultBaseUrl(this.hosts)).replace(/\/+$/, '');
    this.timeOffsetMs = opts.timeOffsetMs ?? 0;
    if (creds.signer) this.signer = creds.signer;
    else if (creds.privateKey || creds.secretKey) {
      this.signer = new BinanceSigner({ secretKey: creds.secretKey, privateKey: creds.privateKey, privateKeyPassphrase: creds.privateKeyPassphrase });
    }
  }

  /** Fetch server time and set `timeOffsetMs` = serverTime − local midpoint. Returns the offset. */
  async syncTime(): Promise<number> {
    const t0 = this.clock();
    const res = (await this.request('GET', this.timePath, {}, 'NONE')) as { serverTime: number };
    const t1 = this.clock();
    this.timeOffsetMs = res.serverTime - Math.round((t0 + t1) / 2);
    this.synced = true;
    return this.timeOffsetMs;
  }

  /** Current timestamp sent with signed requests. */
  timestamp(): number {
    return this.clock() + this.timeOffsetMs;
  }

  /**
   * Low-level request. `path` starts with `/`. Used by every typed method and by `2oolkit binance raw`.
   * Returns the parsed JSON payload.
   */
  async request<T = unknown>(method: HttpMethod, path: string, params: BinanceParams = {}, security: BinanceSecurity = 'NONE'): Promise<T> {
    if (this.sapiOnly && !this.hosts.sapi && !this.opts.baseUrl) {
      throw new BinanceApiError(undefined, `/sapi endpoints are not available on env "${this.env}" — use env prod`, undefined);
    }
    const headers: Record<string, string> = { ...this.extraHeaders() };
    let query: string;
    if (security === 'NONE') {
      query = encodeParams(params);
    } else {
      const apiKey = this.creds.apiKey;
      if (!apiKey) throw new BinanceApiError(undefined, 'apiKey is required for this endpoint', undefined);
      headers['X-MBX-APIKEY'] = apiKey;
      if (security === 'KEY') {
        query = encodeParams(params);
      } else {
        if (!this.signer) throw new BinanceApiError(undefined, 'secretKey (HMAC) or privateKey (RSA/Ed25519) is required for signed endpoints', undefined);
        if (this.opts.autoSyncTime && !this.synced) await this.syncTime();
        query = signQuery(this.signer, this.withTiming(params));
      }
    }
    return this.send<T>(method, path, query, headers);
  }

  /** Builds the exact signed query string for a request (exposed for tests and dry runs). */
  buildSignedQuery(params: BinanceParams): string {
    if (!this.signer) throw new BinanceApiError(undefined, 'no signing key configured', undefined);
    return signQuery(this.signer, this.withTiming(params));
  }

  protected publicGet<T = unknown>(path: string, params: BinanceParams = {}): Promise<T> {
    return this.request<T>('GET', path, params, 'NONE');
  }

  /**
   * MARKET_DATA endpoints that also answer without a key (verified live): send `X-MBX-APIKEY` when an API key is
   * configured, as the docs ask, and fall back to an anonymous request otherwise.
   */
  protected marketData<T = unknown>(path: string, params: BinanceParams = {}): Promise<T> {
    return this.request<T>('GET', path, params, this.creds.apiKey ? 'KEY' : 'NONE');
  }

  protected keyed<T = unknown>(method: HttpMethod, path: string, params: BinanceParams = {}): Promise<T> {
    return this.request<T>(method, path, params, 'KEY');
  }

  protected signed<T = unknown>(method: HttpMethod, path: string, params: BinanceParams = {}): Promise<T> {
    return this.request<T>(method, path, params, 'SIGNED');
  }

  /**
   * SIGNED request with some parameters in an `application/x-www-form-urlencoded` body (needed where the docs
   * reject a parameter in the query string, e.g. `publicKey` of "Create Sub-account API Key V2"). `timestamp` /
   * `recvWindow` go in the query; the signature covers `query + body` and is appended to the body.
   */
  protected async signedBody<T = unknown>(method: HttpMethod, path: string, params: BinanceParams, bodyKeys: readonly string[]): Promise<T> {
    if (this.sapiOnly && !this.hosts.sapi && !this.opts.baseUrl) {
      throw new BinanceApiError(undefined, `/sapi endpoints are not available on env "${this.env}" — use env prod`, undefined);
    }
    const apiKey = this.creds.apiKey;
    if (!apiKey) throw new BinanceApiError(undefined, 'apiKey is required for this endpoint', undefined);
    if (!this.signer) throw new BinanceApiError(undefined, 'secretKey (HMAC) or privateKey (RSA/Ed25519) is required for signed endpoints', undefined);
    if (this.opts.autoSyncTime && !this.synced) await this.syncTime();
    const { query, body } = this.buildSignedQueryAndBody(params, bodyKeys);
    const headers = { ...this.extraHeaders(), 'X-MBX-APIKEY': apiKey, 'Content-Type': 'application/x-www-form-urlencoded' };
    return this.send<T>(method, path, query, headers, body);
  }

  /** Query string and signed body for `signedBody` (exposed for tests and dry runs). */
  buildSignedQueryAndBody(params: BinanceParams, bodyKeys: readonly string[]): { query: string; body: string } {
    if (!this.signer) throw new BinanceApiError(undefined, 'no signing key configured', undefined);
    const q: BinanceParams = {};
    const b: BinanceParams = {};
    for (const [k, v] of Object.entries(params)) (bodyKeys.includes(k) ? b : q)[k] = v;
    return signQueryAndBody(this.signer, encodeParams(this.withTiming(q)), encodeParams(b));
  }

  protected extraHeaders(): Record<string, string> {
    return {};
  }

  private withTiming(params: BinanceParams): BinanceParams {
    const out: BinanceParams = { ...params };
    if (out.recvWindow === undefined && this.opts.recvWindow !== undefined) out.recvWindow = this.opts.recvWindow;
    out.timestamp = this.timestamp();
    return out;
  }

  private clock(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  private async send<T>(method: HttpMethod, path: string, query: string, headers: Record<string, string>, body?: string): Promise<T> {
    let res;
    try {
      res = await requestRaw<T>(`${this.baseUrl}${path}`, { method, query, headers, body, timeoutMs: this.opts.timeoutMs, responseType: this.losslessInts ? 'text' : undefined });
    } catch (err) {
      if (err instanceof HttpError) {
        const body = (this.losslessInts && typeof err.body === 'string' ? parseJsonLossless(err.body) : err.body) as { code?: number; msg?: string } | string | null;
        if (body && typeof body === 'object' && 'msg' in body) {
          throw new BinanceApiError(body.code, `${body.msg} (HTTP ${err.status} ${method} ${path})`, err.status, body);
        }
        throw new BinanceApiError(undefined, `HTTP ${err.status} ${method} ${path}: ${typeof body === 'string' ? body.slice(0, 300) : JSON.stringify(body)}`, err.status, body);
      }
      throw err;
    }
    const rl: Record<string, string> = {};
    res.headers.forEach((value, name) => {
      if (RATE_LIMIT_HEADER.test(name)) rl[name.toLowerCase()] = value;
    });
    this.lastRateLimit = rl;
    const data = (this.losslessInts ? parseJsonLossless(res.data as unknown as string) : res.data) as unknown;
    // Some endpoints report failures as {code<0, msg} inside a 2xx; successes may carry {code:200, msg:"success"}.
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const { code, msg } = data as { code?: unknown; msg?: unknown };
      if (typeof code === 'number' && code < 0 && typeof msg === 'string') throw new BinanceApiError(code, msg, res.status, data);
    }
    return data as T;
  }
}
