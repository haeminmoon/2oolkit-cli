import { createHash, createHmac, randomUUID } from 'crypto';

/**
 * Bithumb request signing.
 *
 * ── Open API v2 (JWT, https://apidocs.bithumb.com/docs/인증-토큰-생성하기) ──
 *   Authorization: Bearer <HS256 JWT>
 *   payload = { access_key, nonce: uuid, timestamp: ms, query_hash?, query_hash_alg?: 'SHA512' }
 *   query_hash = SHA512 hex of the params rendered as an *unencoded* query string, in request order:
 *     scalars          key=value
 *     scalar arrays    key[]=v1&key[]=v2                   (never `key=v1,v2`)
 *     object arrays    key[0][field]=v&key[1][field]=v     (batch orders)
 *   This applies to GET/DELETE query params and to POST JSON bodies alike. The URL itself is
 *   percent-encoded except for the brackets of array keys.
 *
 * ── Legacy API 1.0 (HMAC, https://apidocs.bithumb.com/v1.2.0/docs/인증-헤더-만들기) ──
 *   POST form body = urlencode({ endpoint, ...params })
 *   Api-Sign  = base64( hex( HMAC-SHA512( `${endpoint};${body};${nonce}`, secret ) ) )   (api-client-type 2 → ';')
 *   Api-Nonce = epoch ms, Api-Key = access key
 */

export type BithumbScalar = string | number | boolean;
export type BithumbParamValue = BithumbScalar | null | undefined | BithumbScalar[] | Array<Record<string, BithumbScalar | null | undefined>>;
export type BithumbParams = Record<string, BithumbParamValue>;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Flatten params into [key, value] pairs following the hash rules above. */
function flatten(params: BithumbParams): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      value.forEach((item, i) => {
        if (isPlainObject(item)) {
          for (const [k, v] of Object.entries(item)) if (v !== undefined && v !== null) out.push([`${key}[${i}][${k}]`, String(v)]);
        } else if (item !== undefined && item !== null) {
          out.push([key.endsWith('[]') ? key : `${key}[]`, String(item)]);
        }
      });
    } else {
      out.push([key, String(value)]);
    }
  }
  return out;
}

/** The unencoded string hashed into `query_hash`. */
export function bithumbHashSource(params: BithumbParams): string {
  return flatten(params)
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

/** Query string sent on the wire: percent-encoded values, literal `[]` in array keys. */
export function encodeBithumbQuery(params: BithumbParams): string {
  return flatten(params)
    .map(([k, v]) => {
      const key = k.endsWith('[]') ? `${encodeURIComponent(k.slice(0, -2))}[]` : encodeURIComponent(k);
      return `${key}=${encodeURIComponent(v)}`;
    })
    .join('&');
}

/** Drop undefined/null (and empty arrays) so the body that is sent equals the body that is hashed. */
export function compactBithumbParams<T extends BithumbParams>(params: T): T {
  const out: BithumbParams = {};
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) {
      if (v.length === 0) continue;
      out[k] = v.map((item) =>
        isPlainObject(item) ? Object.fromEntries(Object.entries(item).filter(([, x]) => x !== undefined && x !== null)) : item,
      ) as BithumbParamValue;
      continue;
    }
    out[k] = v;
  }
  return out as T;
}

export function sha512Hex(input: string): string {
  return createHash('sha512').update(input, 'utf-8').digest('hex');
}

/** HS256 JWT `{alg:'HS256',typ:'JWT'}` signed with the secret's UTF-8 bytes. */
export function signBithumbJwt(payload: Record<string, unknown>, secret: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

export interface BithumbTokenInput {
  accessKey: string;
  secretKey: string;
  params?: BithumbParams;
  /** Injectable for tests; defaults to a random UUID. */
  nonce?: string;
  /** Injectable for tests; defaults to Date.now(). */
  timestamp?: number;
}

export function bithumbJwtPayload(input: Omit<BithumbTokenInput, 'secretKey'>): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    access_key: input.accessKey,
    nonce: input.nonce ?? randomUUID(),
    timestamp: input.timestamp ?? Date.now(),
  };
  const source = input.params ? bithumbHashSource(input.params) : '';
  if (source) {
    payload.query_hash = sha512Hex(source);
    payload.query_hash_alg = 'SHA512';
  }
  return payload;
}

export function createBithumbToken(input: BithumbTokenInput): string {
  return signBithumbJwt(bithumbJwtPayload(input), input.secretKey);
}

// ─── Legacy HMAC ─────────────────────────────────────────────────────────

/** Form body for a legacy call: `endpoint` first, then the params, urlencoded (URLSearchParams rules). */
export function bithumbLegacyBody(endpoint: string, params: Record<string, BithumbScalar | undefined | null>): string {
  const form = new URLSearchParams();
  form.append('endpoint', endpoint);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) form.append(k, String(v));
  return form.toString();
}

/** `${endpoint};${body};${nonce}` — the string HMAC'd for api-client-type 2. */
export function bithumbLegacySignString(endpoint: string, body: string, nonce: string): string {
  return `${endpoint};${body};${nonce}`;
}

export function bithumbLegacySign(endpoint: string, body: string, nonce: string, secret: string): string {
  const hex = createHmac('sha512', secret).update(bithumbLegacySignString(endpoint, body, nonce), 'utf-8').digest('hex');
  return Buffer.from(hex, 'utf-8').toString('base64');
}

export function bithumbLegacyHeaders(input: { accessKey: string; secretKey: string; endpoint: string; body: string; nonce?: string }): Record<string, string> {
  const nonce = input.nonce ?? String(Date.now());
  return {
    'api-client-type': '2',
    'Api-Key': input.accessKey,
    'Api-Nonce': nonce,
    'Api-Sign': bithumbLegacySign(input.endpoint, input.body, nonce, input.secretKey),
  };
}
