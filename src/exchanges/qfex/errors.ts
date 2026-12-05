import { ExchangeError } from '../../core/errors';
import { QFEX_ID } from './constants';
import type { QfexWsError } from './types';

/** Request rejected locally before anything was sent. */
export class QfexValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QfexValidationError';
  }
}

/** Error frame from the trade WebSocket (`{"err":{error_code,message,incoming_message}}`) promoted to a request failure. */
export class QfexWsApiError extends ExchangeError {
  constructor(public readonly frame: QfexWsError) {
    super(QFEX_ID, frame.error_code, frame.message ?? frame.error_code, frame);
    this.name = 'QfexWsApiError';
  }
  get isRateLimited(): boolean {
    return this.frame.error_code === 'RateLimited';
  }
}

/** No response in time — the request MAY have reached the engine. Reconcile (open orders / positions) before retrying. */
export class QfexTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QfexTimeoutError';
  }
}

/** The socket closed while a request was in flight — its outcome is unknown. */
export class QfexDisconnectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QfexDisconnectedError';
  }
}

/** Trade WebSocket authentication was rejected (`{"authenticated":false}`): bad key/secret, key scope or account_id. */
export class QfexAuthError extends ExchangeError {
  constructor(message: string) {
    super(QFEX_ID, 'AuthRejected', message);
    this.name = 'QfexAuthError';
  }
}
