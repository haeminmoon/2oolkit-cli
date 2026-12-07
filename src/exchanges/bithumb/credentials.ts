import type { CredentialSpec } from '../../core/types';

/** One key pair serves both the JWT API (v2) and the legacy HMAC API (Api-Key / Api-Sign). */
export const BITHUMB_CREDENTIALS: CredentialSpec[] = [
  { key: 'accessKey', label: 'API Key', env: 'BITHUMB_ACCESS_KEY', description: 'API key (JWT access_key / legacy Api-Key)', required: true },
  { key: 'secretKey', env: 'BITHUMB_SECRET_KEY', description: 'API secret key', required: true, secret: true },
];
