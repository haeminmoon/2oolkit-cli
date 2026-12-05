import type { CredentialSpec } from '../../core/types';

export const FLIPSTER_CREDENTIALS: CredentialSpec[] = [
  { key: 'apiKey', env: 'FLIPSTER_API_KEY', description: 'API key (starts with "3|"), from flipster.io › API management', required: true },
  { key: 'secretKey', env: 'FLIPSTER_SECRET_KEY', description: 'API secret used for HMAC-SHA256 signing', required: true, secret: true },
];
