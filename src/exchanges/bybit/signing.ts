import { createHmac, createSign } from 'crypto';

/**
 * Bybit V5 request signing (docs /v5/guide → "Create A Request", /v5/ws/connect → "Authentication").
 *
 *   REST payload = timestamp + apiKey + recvWindow + (GET ? queryString : jsonBodyString)
 *   WS auth      = "GET/realtime" + expires
 *
 * System-generated keys sign with HMAC-SHA256 → lowercase hex.
 * Self-generated (RSA) keys sign with RSA-SHA256 (PKCS#1 v1.5) → base64.
 * The signed string must be byte-identical to the query/body actually sent (else 10004).
 */

export type BybitSignType = 'hmac' | 'rsa';

/** Accept PEM with real newlines or with literal `\n` (common when stored in env vars / JSON). */
export function normalizePrivateKey(secret: string): string {
  const s = secret.includes('\\n') ? secret.replace(/\\n/g, '\n') : secret;
  if (s.includes('-----BEGIN')) return s.trim();
  // bare base64 PKCS#8 body → wrap as PEM
  const body = s.replace(/\s+/g, '');
  const lines = body.match(/.{1,64}/g) ?? [];
  return `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----`;
}

/** A secret containing a PEM private key header is an RSA key; anything else is an HMAC secret. */
export function detectSignType(secret: string): BybitSignType {
  return /-----BEGIN (RSA |ENCRYPTED )?PRIVATE KEY-----/.test(secret.replace(/\\n/g, '\n')) ? 'rsa' : 'hmac';
}

/** Sign `message` with an HMAC secret (hex) or an RSA private key (base64). */
export function signMessage(secret: string, message: string, type: BybitSignType = detectSignType(secret)): string {
  if (type === 'rsa') {
    return createSign('RSA-SHA256').update(message, 'utf8').sign(normalizePrivateKey(secret), 'base64');
  }
  return createHmac('sha256', secret).update(message, 'utf8').digest('hex');
}

/** timestamp + apiKey + recvWindow + payload */
export function restSignPayload(timestamp: string | number, apiKey: string, recvWindow: string | number, payload: string): string {
  return `${timestamp}${apiKey}${recvWindow}${payload}`;
}

export interface RestAuthInput {
  apiKey: string;
  secret: string;
  timestamp: number | string;
  recvWindow: number | string;
  /** GET: the exact query string (no '?'); POST: the exact JSON body. */
  payload: string;
  signType?: BybitSignType;
}

/** X-BAPI-* headers for a private REST request. X-BAPI-SIGN-TYPE: 2 is sent as the official examples do. */
export function buildRestAuthHeaders(input: RestAuthInput): Record<string, string> {
  const timestamp = String(input.timestamp);
  const recvWindow = String(input.recvWindow);
  return {
    'X-BAPI-API-KEY': input.apiKey,
    'X-BAPI-TIMESTAMP': timestamp,
    'X-BAPI-RECV-WINDOW': recvWindow,
    'X-BAPI-SIGN': signMessage(input.secret, restSignPayload(timestamp, input.apiKey, recvWindow, input.payload), input.signType),
    'X-BAPI-SIGN-TYPE': '2',
  };
}

/** Signature for the WebSocket `auth` op: sign("GET/realtime" + expires). */
export function signWsAuth(secret: string, expires: number, type?: BybitSignType): string {
  return signMessage(secret, `GET/realtime${expires}`, type);
}

/** `{ op: 'auth', args: [apiKey, expires, signature] }` — expires is epoch ms in the future. */
export function buildWsAuthMessage(
  apiKey: string,
  secret: string,
  expires: number,
  opts: { signType?: BybitSignType; reqId?: string } = {},
): { req_id?: string; op: 'auth'; args: [string, number, string] } {
  return {
    ...(opts.reqId ? { req_id: opts.reqId } : {}),
    op: 'auth',
    args: [apiKey, expires, signWsAuth(secret, expires, opts.signType)],
  };
}

/**
 * Query string used both for signing and sending: keys sorted, undefined/null/'' dropped,
 * arrays comma-joined, values URI-encoded (e.g. `No VIP` → `No%20VIP` as the docs require).
 */
export function buildSignedQuery(params: Record<string, unknown> = {}): string {
  return Object.keys(params)
    .filter((k) => {
      const v = params[k];
      return v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0);
    })
    .sort()
    .map((k) => {
      const v = params[k];
      const s = Array.isArray(v) ? v.map(String).join(',') : String(v);
      return `${encodeURIComponent(k)}=${isPreEncodedCursor(k, s) ? s : encodeURIComponent(s)}`;
    })
    .join('&');
}

const CURSOR_KEYS = new Set(['cursor', 'nextCursor', 'nextPageCursor']);

/**
 * Bybit returns nextPageCursor already percent-encoded (e.g. `lastid%3D123%26lasttime%3D…`).
 * The official SDKs send it back verbatim, so we do too instead of encoding it a second time.
 */
function isPreEncodedCursor(key: string, value: string): boolean {
  return CURSOR_KEYS.has(key) && /%[0-9A-Fa-f]{2}/.test(value) && /^[A-Za-z0-9%._~-]*$/.test(value);
}

/** JSON body used both for signing and sending: top-level undefined/null dropped. */
export function buildSignedBody(params: Record<string, unknown> = {}): string {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) out[k] = v;
  return JSON.stringify(out);
}
