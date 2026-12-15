import { createHmac, randomBytes } from 'crypto';
import { namedCode } from '../../core/codes';

/**
 * QFEX auth (REST, funding service and trade WebSocket share one scheme):
 *   signature = hex( HMAC-SHA256(secretKey, `${nonce}:${unix_ts}`) )
 * The nonce is random hex (≤ 100 chars, unique within 15 min); unix_ts is seconds and must be within 5 min of server time.
 * Method, path, query and body are not part of the signed string.
 */
export interface QfexAuthParts {
  nonce: string;
  /** Unix seconds. */
  unixTs: number;
  signature: string;
}

export function qfexSignature(secretKey: string, nonce: string, unixTs: number): string {
  return createHmac('sha256', secretKey).update(`${nonce}:${unixTs}`).digest('hex');
}

/** Fresh nonce (32 hex chars) + timestamp + signature. Pass `nowMs`/`nonce` for deterministic tests. */
export function signQfexAuth(secretKey: string, opts: { nowMs?: number; nonce?: string } = {}): QfexAuthParts {
  if (!secretKey) throw new Error('QFEX secret key is required to sign requests');
  const nonce = opts.nonce ?? randomBytes(16).toString('hex');
  if (!/^[0-9a-fA-F]{1,100}$/.test(nonce)) throw new Error('QFEX nonce must be hex, at most 100 characters');
  const unixTs = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  return { nonce, unixTs, signature: qfexSignature(secretKey, nonce, unixTs) };
}

/** REST / funding-service headers. `accountId` selects a subaccount (`x-qfex-requested-account-id`). */
export function qfexRestHeaders(
  apiKey: string,
  secretKey: string,
  opts: { accountId?: string; nowMs?: number; nonce?: string } = {},
): Record<string, string> {
  if (!apiKey) throw new Error('QFEX API (public) key is required to sign requests');
  const { nonce, unixTs, signature } = signQfexAuth(secretKey, opts);
  const headers: Record<string, string> = {
    'x-qfex-public-key': apiKey,
    'x-qfex-hmac-signature': signature,
    'x-qfex-nonce': nonce,
    'x-qfex-timestamp': String(unixTs),
  };
  if (opts.accountId) headers['x-qfex-requested-account-id'] = opts.accountId;
  return headers;
}

/** Trade WebSocket `auth` message. `builderCode` attributes the connection's orders/stops/TWAPs to a builder. */
export function qfexWsAuthMessage(
  apiKey: string,
  secretKey: string,
  opts: { accountId?: string; builderCode?: string | null; nowMs?: number; nonce?: string } = {},
): { type: 'auth'; params: Record<string, unknown> } {
  if (!apiKey) throw new Error('QFEX API (public) key is required to authenticate');
  const { nonce, unixTs, signature } = signQfexAuth(secretKey, opts);
  const params: Record<string, unknown> = {
    hmac: { public_key: apiKey, nonce, unix_ts: unixTs, signature },
  };
  if (opts.accountId) params.account_id = opts.accountId;
  // every session signs in through here: a word that means none (`namedCode`) never goes out as a code
  const builderCode = namedCode(opts.builderCode);
  if (builderCode) params.builder_code = builderCode;
  return { type: 'auth', params };
}
