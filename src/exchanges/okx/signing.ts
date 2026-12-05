import { createHmac } from 'crypto';

/**
 * OKX V5 signing (https://www.okx.com/docs-v5/en/#overview-rest-authentication-signature).
 *
 *   sign = Base64(HMAC-SHA256(secretKey, timestamp + METHOD + requestPath + body))
 *
 * - timestamp: ISO 8601 UTC with milliseconds (2020-12-08T09:08:57.715Z); rejected if > 30 s off server time (50102)
 * - requestPath includes the query string (`/api/v5/account/balance?ccy=BTC`); GET params are part of the path
 * - body: the exact JSON string sent (empty for GET)
 * The signed path/body must be byte-identical to what is sent, or OKX answers 50113.
 */
export function okxSign(prehash: string, secretKey: string): string {
  return createHmac('sha256', secretKey).update(prehash).digest('base64');
}

export function okxPrehash(timestamp: string, method: string, requestPath: string, body = ''): string {
  return `${timestamp}${method.toUpperCase()}${requestPath}${body}`;
}

/** ISO 8601 ms timestamp, shifted by a server-clock offset (ms). */
export function okxTimestamp(offsetMs = 0, now = Date.now()): string {
  return new Date(now + offsetMs).toISOString();
}

export interface OkxAuthCredentials {
  apiKey: string;
  secretKey: string;
  passphrase: string;
}

/** The four OK-ACCESS-* headers for one request. */
export function okxAuthHeaders(
  creds: OkxAuthCredentials,
  method: string,
  requestPath: string,
  body: string,
  timestamp: string,
): Record<string, string> {
  return {
    'OK-ACCESS-KEY': creds.apiKey,
    'OK-ACCESS-SIGN': okxSign(okxPrehash(timestamp, method, requestPath, body), creds.secretKey),
    'OK-ACCESS-TIMESTAMP': timestamp,
    'OK-ACCESS-PASSPHRASE': creds.passphrase,
  };
}

/**
 * WebSocket login args. timestamp is Unix SECONDS (string); sign covers `timestamp + 'GET' + '/users/self/verify'`.
 * Docs: https://www.okx.com/docs-v5/en/#overview-websocket-login
 */
export function okxWsLoginArgs(
  creds: OkxAuthCredentials,
  timestampSec: string,
): { apiKey: string; passphrase: string; timestamp: string; sign: string } {
  return {
    apiKey: creds.apiKey,
    passphrase: creds.passphrase,
    timestamp: timestampSec,
    sign: okxSign(okxPrehash(timestampSec, 'GET', '/users/self/verify'), creds.secretKey),
  };
}
