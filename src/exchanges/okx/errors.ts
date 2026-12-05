import { ExchangeError } from '../../core/errors';
import { OKX_AMBIGUOUS_CODES, OKX_ERROR } from './constants';

/**
 * OKX business error (envelope code ≠ "0", or an HTTP 4xx/5xx whose body carries an OKX code).
 * Branch on `code` (+ `subCode`), never on the message — wording changes without notice.
 *
 * For order-type endpoints the envelope says "1" and the real reason is data[].sCode; that sCode is lifted into
 * `code`, its subCode into `subCode` (e.g. 51008 sub 1000 = insufficient balance, 1001 = insufficient margin).
 * Extends core ExchangeError so the CLI prints/serializes it like every other exchange error.
 */
export class OkxApiError extends ExchangeError {
  declare public readonly code: number;

  constructor(
    code: number,
    public readonly msg: string,
    public readonly path: string,
    public readonly httpStatus?: number,
    /** Sub-reason inside the same code, '' when absent. */
    public readonly subCode: string = '',
    data?: unknown,
  ) {
    super('okx', code, msg, data);
    this.name = 'OkxApiError';
    this.message = `[okx] ${code}${subCode ? `_${subCode}` : ''} ${msg} (${path})`;
  }

  isRateLimited(): boolean {
    return this.code === OKX_ERROR.RATE_LIMIT || this.code === OKX_ERROR.TOO_FREQUENT || this.code === OKX_ERROR.ORDER_RATE_LIMIT;
  }

  isTimestampError(): boolean {
    return this.code === OKX_ERROR.TIMESTAMP_EXPIRED || this.code === OKX_ERROR.INVALID_TIMESTAMP;
  }

  /** Timeouts / 5xx-class codes: the request may have been processed — reconcile (query by clOrdId) before retrying. */
  isAmbiguous(): boolean {
    return OKX_AMBIGUOUS_CODES.includes(this.code);
  }

  /** The key itself was rejected (not a clock or signature-construction problem). */
  isAuthRejection(): boolean {
    return [
      OKX_ERROR.API_FROZEN,
      OKX_ERROR.ENV_MISMATCH,
      OKX_ERROR.PASSPHRASE_INCORRECT,
      OKX_ERROR.IP_NOT_WHITELISTED,
      OKX_ERROR.INVALID_API_KEY,
      OKX_ERROR.API_KEY_NOT_EXIST,
      OKX_ERROR.NO_PERMISSION,
      OKX_ERROR.IP_BLOCKED,
    ].includes(this.code as never);
  }
}

interface EnvelopeLike {
  code?: unknown;
  msg?: unknown;
  data?: unknown;
}

function toCode(raw: unknown): number {
  const n = Number(raw);
  return raw !== '' && raw !== null && raw !== undefined && Number.isFinite(n) ? n : -1;
}

/**
 * Envelope → OkxApiError. If data[] has a failed row with sCode (order-type endpoints), that row's reason wins.
 * Exported for tests and for callers that inspect batch rows themselves.
 */
export function toOkxApiError(body: EnvelopeLike | null | undefined, path: string, httpStatus?: number): OkxApiError {
  const rows: unknown[] = Array.isArray(body?.data) ? (body!.data as unknown[]) : [];
  const failed = rows.find((r): r is { sCode: unknown; sMsg?: unknown; subCode?: unknown } => {
    if (!r || typeof r !== 'object') return false;
    const s = (r as { sCode?: unknown }).sCode;
    return s !== undefined && s !== '' && s !== '0';
  });
  if (failed) {
    return new OkxApiError(
      toCode(failed.sCode),
      String(failed.sMsg || body?.msg || 'unknown error'),
      path,
      httpStatus,
      String(failed.subCode ?? ''),
      body?.data,
    );
  }
  return new OkxApiError(toCode(body?.code), String(body?.msg || 'unknown error'), path, httpStatus, '', body?.data);
}
