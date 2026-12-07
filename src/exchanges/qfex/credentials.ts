import type { CredentialSpec } from '../../core/types';
import { QFEX_DEFAULT_BUILDER_CODE } from './constants';

export const QFEX_CREDENTIALS: CredentialSpec[] = [
  { key: 'apiKey', label: 'Public Key', env: 'QFEX_API_KEY', description: 'Public API key (qfex_pub_…) from Developer Settings', required: true },
  { key: 'secretKey', env: 'QFEX_SECRET_KEY', description: 'Secret API key', required: true, secret: true },
  {
    key: 'accountId',
    env: 'QFEX_ACCOUNT_ID',
    description: 'Subaccount UUID to act as (REST header + trade WS auth); empty = primary account',
  },
  { key: 'env', env: 'QFEX_ENV', description: 'prod (qfex.com) | uat (qfex.io, no real funds)', default: 'prod' },
  {
    key: 'builderCode',
    env: 'QFEX_BUILDER_CODE',
    description: 'Builder code attached to trade WebSocket sessions ("none" to disable)',
    default: QFEX_DEFAULT_BUILDER_CODE,
  },
  { key: 'apiVersion', env: 'QFEX_API_VERSION', description: 'Pin a REST contract date (e.g. 2026-10-29); empty = latest' },
];
