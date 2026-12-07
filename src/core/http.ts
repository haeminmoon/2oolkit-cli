/**
 * Shared HTTP layer for every exchange client.
 *
 * Exchanges sign the exact bytes they receive, so this layer never re-encodes what the caller
 * built: pass a pre-built query string / raw body string when the signature depends on it.
 */

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';

export type QueryValue = string | number | boolean | null | undefined | Array<string | number | boolean>;
export type QueryParams = Record<string, QueryValue>;

export interface RequestOptions {
  method?: HttpMethod;
  /** Object → encoded with buildQuery(); string → appended verbatim (without leading '?'). */
  query?: QueryParams | string;
  /** Object → JSON.stringify; string → sent verbatim (use when the signature covers the body bytes). */
  body?: unknown;
  /** application/x-www-form-urlencoded body. Mutually exclusive with `body`. */
  form?: QueryParams;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** 'text' returns the raw body string unparsed (e.g. to keep integers above 2^53 exact). Default 'json'. */
  responseType?: 'json' | 'text';
}

export const DEFAULT_TIMEOUT_MS = 30_000;

/** Error for any non-2xx response. `body` is the parsed JSON when possible, else the raw text. */
export class HttpError extends Error {
  /**
   * The address without its query: a signed request carries its signature (and some a listen key) there, and an
   * error object is what a program logs whole.
   */
  public readonly url: string;
  constructor(
    public readonly status: number,
    public readonly method: string,
    url: string,
    public readonly body: unknown,
    /** Response headers (Retry-After, rate-limit counters, …). */
    public readonly headers?: Headers,
  ) {
    super(`HTTP ${status} ${method} ${stripQuery(url)}: ${summarize(body)}`);
    this.name = 'HttpError';
    this.url = stripQuery(url);
  }
}

/**
 * Encode params in insertion order, skipping undefined/null.
 * Arrays are joined with commas by default (`arrayFormat: 'repeat'` → `k=a&k=b`, `'brackets'` → `k[]=a&k[]=b`).
 */
export function buildQuery(
  params: QueryParams,
  opts: { arrayFormat?: 'comma' | 'repeat' | 'brackets'; encode?: boolean } = {},
): string {
  const { arrayFormat = 'comma', encode = true } = opts;
  const enc = encode ? encodeURIComponent : (s: string) => s;
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      if (arrayFormat === 'comma') {
        parts.push(`${enc(key)}=${enc(value.map(String).join(','))}`);
      } else {
        const k = arrayFormat === 'brackets' ? `${key}[]` : key;
        for (const v of value) parts.push(`${enc(k)}=${enc(String(v))}`);
      }
    } else {
      parts.push(`${enc(key)}=${enc(String(value))}`);
    }
  }
  return parts.join('&');
}

/** Drop undefined/null entries (handy before JSON-encoding a request body). */
export function compact<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== null) out[k] = v;
  }
  return out as Partial<T>;
}

export interface RawResponse<T = unknown> {
  status: number;
  headers: Headers;
  data: T;
}

/** Perform a request and return status, headers and parsed body. Throws HttpError on non-2xx. */
export async function requestRaw<T = unknown>(url: string, opts: RequestOptions = {}): Promise<RawResponse<T>> {
  const method = opts.method ?? 'GET';
  let fullUrl = url;
  if (opts.query !== undefined) {
    const qs = typeof opts.query === 'string' ? opts.query : buildQuery(opts.query);
    if (qs) fullUrl += (url.includes('?') ? '&' : '?') + qs;
  }

  const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
  let body: string | undefined;
  if (opts.form !== undefined) {
    body = buildQuery(opts.form);
    headers['Content-Type'] ??= 'application/x-www-form-urlencoded';
  } else if (opts.body !== undefined) {
    body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    if (!hasHeader(headers, 'content-type')) headers['Content-Type'] = 'application/json';
  }

  // One time limit for the whole exchange — connecting, the headers and the body: a body that stalls after the
  // headers must not leave a caller (a bot's cancel, say) waiting for ever.
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res: Response;
    try {
      // Redirects are not followed: the request carries API keys, signatures and sometimes a secret in its headers
      // or body, and a redirect would hand them to whatever address the answer names.
      res = await fetch(fullUrl, { method, headers, body, signal: controller.signal, redirect: 'manual' });
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw new Error(`Request timed out after ${timeoutMs}ms: ${method} ${stripQuery(fullUrl)}`);
      throw new Error(`Network error: ${method} ${stripQuery(fullUrl)}: ${(err as Error).message}`);
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`${method} ${stripQuery(fullUrl)} answered with a redirect (HTTP ${res.status}); it was not followed, so that credentials are never sent on to another address`);
    }

    let text: string;
    try {
      text = await readBody(res);
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw new Error(`Request timed out after ${timeoutMs}ms while reading the response: ${method} ${stripQuery(fullUrl)}`);
      throw err instanceof ResponseTooLarge ? new Error(`${method} ${stripQuery(fullUrl)}: ${err.message}`) : new Error(`Network error: ${method} ${stripQuery(fullUrl)}: ${(err as Error).message}`);
    }
    const data = opts.responseType === 'text' ? text : parseBody(text);
    if (!res.ok) throw new HttpError(res.status, method, fullUrl, data, res.headers);
    return { status: res.status, headers: res.headers, data: data as T };
  } finally {
    clearTimeout(timer);
  }
}

/** No API answer is anywhere near this size; a response that is must not be read into memory to the end. */
export const MAX_RESPONSE_BYTES = 128 * 1024 * 1024;

class ResponseTooLarge extends Error {}

async function readBody(res: Response): Promise<string> {
  if (!res.body) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new ResponseTooLarge(`the response is larger than ${MAX_RESPONSE_BYTES / 1024 / 1024} MB; reading stopped`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Perform a request and return the parsed body. Throws HttpError on non-2xx. */
export async function request<T = unknown>(url: string, opts: RequestOptions = {}): Promise<T> {
  return (await requestRaw<T>(url, opts)).data;
}

function parseBody(text: string): unknown {
  if (text === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  return Object.keys(headers).some((h) => h.toLowerCase() === name);
}

function stripQuery(url: string): string {
  const i = url.indexOf('?');
  return i === -1 ? url : url.slice(0, i);
}

function summarize(body: unknown): string {
  const s = typeof body === 'string' ? body : JSON.stringify(body);
  return s.length > 500 ? s.slice(0, 500) + '…' : s;
}
