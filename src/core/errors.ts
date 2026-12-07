import { HttpError } from './http';
import { scrub, scrubDeep } from './redaction';

/** An error the user can fix; `hint` is printed as a suggested next step. */
export class ActionableError extends Error {
  constructor(
    message: string,
    public readonly hint?: string,
  ) {
    super(message);
    this.name = 'ActionableError';
  }
}

/**
 * Required settings of an account have no value. The one error that is fixed on the spot: a person at a terminal is
 * offered the key registration page (`setMissingKeysHandler` in `cli.ts`), an AI tool is told to offer it.
 *
 * Thrown by `requireCredentials`, by a module whose requirement is "one of these keys" (`missingCredentials` in
 * `config.ts`), and by a client that finds out only when an operation signs. A client does not know which account
 * its keys came from: it leaves `profile` out and the CLI fills it in (`action` in `cli.ts`).
 */
export class MissingCredentialsError extends ActionableError {
  constructor(
    message: string,
    hint: string,
    public readonly exchange: string,
    public profile: string | undefined,
    /** Names of the settings that have no value. */
    public readonly missing: string[],
  ) {
    super(message, hint);
  }
}

/**
 * Error returned by an exchange inside a 2xx envelope (e.g. `{ code: 51008, msg: ... }`).
 * Clients throw this so callers see one error shape regardless of exchange.
 */
export class ExchangeError extends Error {
  constructor(
    public readonly exchange: string,
    public readonly code: string | number | undefined,
    message: string,
    public readonly data?: unknown,
    /** HTTP status when the error came from a non-2xx response. */
    public readonly status?: number,
  ) {
    super(`[${exchange}]${code !== undefined ? ` ${code}` : ''} ${message}`);
    this.name = 'ExchangeError';
  }
}

/**
 * Exchange messages that mean "your credentials/signature were rejected", e.g. OKX `Invalid Sign`, Bybit `error sign!`,
 * Binance `Signature for this request is not valid.`, Upbit `jwt_verification` / `invalid_access_key`,
 * `API key is invalid`, `Invalid passphrase`.
 */
const AUTH_MESSAGE =
  /\b401\b|unauthori[sz]ed|signature|\bsign\b|jwt|invalid[ _-]?(api[ _-]?|access[ _-]?|secret[ _-]?)?(key|token|passphrase)|(api|access)[ _-]?key\b.{0,30}\b(invalid|not exist|expired|incorrect|wrong)|passphrase|permission denied|not authori[sz]ed/i;

/** Print an error and set a failing exit code. Never throws. */
export function handleError(err: unknown, opts: { json?: boolean } = {}): void {
  process.exitCode = 1;
  if (opts.json) {
    console.error(JSON.stringify(serializeError(err), null, 2));
    return;
  }
  if (err instanceof ActionableError) {
    console.error(`Error: ${scrub(err.message)}`);
    if (err.hint) console.error(`Try: ${scrub(err.hint)}`);
    return;
  }
  if (err instanceof Error) {
    console.error(`Error: ${scrub(err.message)}`);
    const status = statusOf(err);
    if (status === 429) {
      const retry = retryAfterOf(err);
      console.error(retry !== undefined ? `Rate limited — retry after ${retry}s` : 'Rate limited — slow down and retry later');
    } else if (status === 401 || (err instanceof ExchangeError && AUTH_MESSAGE.test(err.message))) {
      console.error('Try: check credentials with `2oolkit config list`');
    } else if (status === 403) {
      console.error('Try: check credentials (`2oolkit config list`), API-key permissions and IP allowlist');
    }
    if (process.env.DEBUG && err.stack) console.error(scrub(err.stack));
    return;
  }
  console.error('Unknown error:', scrub(String(err)));
}

/** HTTP status carried by any error shape (HttpError, ExchangeError, exchange-specific errors with `status`). */
function statusOf(err: Error): number | undefined {
  const s = (err as { status?: unknown }).status;
  return typeof s === 'number' ? s : undefined;
}

/** Retry-After seconds from response headers or a `retryAfter` field (seconds) set by an exchange client. */
function retryAfterOf(err: Error): string | undefined {
  const headers = (err as { headers?: unknown }).headers;
  const fromHeader = headers instanceof Headers ? headers.get('retry-after') : undefined;
  if (fromHeader) return fromHeader;
  const field = (err as { retryAfter?: unknown }).retryAfter;
  return typeof field === 'number' || typeof field === 'string' ? String(field) : undefined;
}

/** An error as data, for `--json`. Passed through the secret net like everything that is printed. */
export function serializeError(err: unknown): Record<string, unknown> {
  return scrubDeep(describeError(err));
}

function describeError(err: unknown): Record<string, unknown> {
  if (err instanceof HttpError) {
    return { error: err.name, status: err.status, method: err.method, message: err.message, body: err.body };
  }
  if (err instanceof ExchangeError) {
    return { error: err.name, exchange: err.exchange, code: err.code, status: err.status, message: err.message, data: err.data };
  }
  if (err instanceof MissingCredentialsError) return { error: err.name, code: 'missing_credentials', exchange: err.exchange, profile: err.profile, missing: err.missing, message: err.message, hint: err.hint };
  if (err instanceof ActionableError) return { error: err.name, message: err.message, hint: err.hint };
  if (err instanceof Error) return { error: err.name, message: err.message };
  return { error: 'Unknown', message: String(err) };
}
