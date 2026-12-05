import { ExchangeError } from '../../core/errors';
import { HttpError } from '../../core/http';
import { TOKEN_ERROR_CODES } from './constants';

/**
 * Any Toss failure: the BFF error envelope `{ error: { requestId, code, message, data? } }` (edge responses carry
 * `referenceId` instead of `requestId`), or the OAuth2 shape `{ error, error_description }` from /oauth2/token.
 * Extends ExchangeError so callers see one error shape across exchanges; `code` is the flat Toss code
 * (`insufficient-buying-power`, `invalid_client`, …), `data` the hint object the server attached.
 *
 * `requestId` falls back to the `X-Request-Id`, `referenceId` or `x-amz-cf-id` response header when the body has
 * none (overview.md → 에러 응답: "requestId 가 누락된 경우, 응답 헤더의 referenceId 또는 x-amz-cf-id").
 * `retryAfter` is the 429 `Retry-After` header in seconds (overview.md → Rate Limits → 응답 헤더).
 */
export class TossApiError extends ExchangeError {
  declare readonly status: number;
  readonly requestId?: string;
  readonly retryAfter?: number;

  constructor(params: { code: string; message: string; status: number; requestId?: string; data?: unknown; retryAfter?: number }) {
    const where = [params.status ? `HTTP ${params.status}` : undefined, params.requestId ? `requestId ${params.requestId}` : undefined]
      .filter(Boolean)
      .join(', ');
    super('toss', params.code, `${params.message || params.code}${where ? ` (${where})` : ''}`, params.data, params.status);
    this.requestId = params.requestId;
    if (params.retryAfter !== undefined) this.retryAfter = params.retryAfter;
  }

  /** A 401 that a fresh token may fix. */
  get isTokenError(): boolean {
    return this.status === 401 && TOKEN_ERROR_CODES.has(String(this.code));
  }

  get isRateLimited(): boolean {
    return this.status === 429 || this.code === 'rate-limit-exceeded' || this.code === 'edge-rate-limit-exceeded';
  }
}

/** Map a non-2xx HttpError (body already parsed by core/http) to a TossApiError. */
export function toTossError(err: HttpError): TossApiError {
  const body = err.body as Record<string, unknown> | string | null;
  const headerId = requestIdFromHeaders(err.headers);
  const retryAfter = retryAfterSeconds(err.headers?.get('retry-after'));
  const extra = retryAfter !== undefined ? { retryAfter } : {};
  if (body && typeof body === 'object' && body.error !== undefined) {
    const e = body.error;
    if (e && typeof e === 'object') {
      const o = e as Record<string, unknown>;
      return new TossApiError({
        code: typeof o.code === 'string' ? o.code : `http-${err.status}`,
        message: typeof o.message === 'string' ? o.message : '',
        status: err.status,
        requestId: str(o.requestId) ?? str(o.referenceId) ?? headerId,
        data: o.data ?? undefined,
        ...extra,
      });
    }
    if (typeof e === 'string') {
      return new TossApiError({ code: e, message: str(body.error_description) ?? '', status: err.status, requestId: headerId, ...extra });
    }
  }
  const text = typeof body === 'string' ? body : body === null ? '' : JSON.stringify(body);
  return new TossApiError({ code: `http-${err.status}`, message: text.slice(0, 300), status: err.status, requestId: headerId, ...extra });
}

/** A 2xx body that still carries an error envelope (defensive; the API documents non-2xx for errors). */
export function envelopeError(status: number, body: unknown, headers?: Headers): TossApiError | undefined {
  if (!body || typeof body !== 'object' || !('error' in body)) return undefined;
  if ('result' in body) return undefined;
  const e = (body as { error: unknown }).error;
  if (!e || typeof e !== 'object') return undefined;
  const o = e as Record<string, unknown>;
  if (typeof o.code !== 'string') return undefined;
  return new TossApiError({
    code: o.code,
    message: str(o.message) ?? '',
    status,
    requestId: str(o.requestId) ?? str(o.referenceId) ?? requestIdFromHeaders(headers),
    data: o.data ?? undefined,
  });
}

/** `X-Request-Id` → `referenceId` → `x-amz-cf-id` (the ids the docs ask for in support requests). */
export function requestIdFromHeaders(headers: Headers | undefined): string | undefined {
  if (!headers) return undefined;
  return str(headers.get('x-request-id')) ?? str(headers.get('referenceid')) ?? str(headers.get('x-amz-cf-id'));
}

/**
 * `Retry-After` → seconds (non-negative). Accepts delta-seconds (what Toss documents: "재시도 권장 초") and, per
 * RFC 9110, an HTTP-date. Unparseable or absent → undefined.
 */
export function retryAfterSeconds(value: string | null | undefined, now: number = Date.now()): number | undefined {
  if (value === null || value === undefined) return undefined;
  const v = value.trim();
  if (v === '') return undefined;
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v);
  const at = Date.parse(v);
  if (Number.isNaN(at)) return undefined;
  return Math.max(0, Math.ceil((at - now) / 1000));
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}
