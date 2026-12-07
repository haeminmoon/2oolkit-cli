import type { CredentialSpec } from '../../core/types';

export const BACKPACK_CREDENTIALS: CredentialSpec[] = [
  { key: 'apiKey', env: 'BACKPACK_API_KEY', description: 'API key: base64 Ed25519 public (verifying) key', required: true },
  {
    key: 'secretKey',
    label: 'API Secret',
    env: 'BACKPACK_SECRET_KEY',
    description: 'API secret: base64 Ed25519 private key seed (32 bytes)',
    required: true,
    secret: true,
  },
  {
    key: 'window',
    env: 'BACKPACK_WINDOW',
    description: 'X-Window in ms for signed requests (max 600000)',
    default: '5000',
  },
  {
    key: 'brokerId',
    env: 'BACKPACK_BROKER_ID',
    description: 'Optional X-Broker-Id header (uint16) sent with order execution (none by default)',
  },
  {
    key: 'brokerKey',
    env: 'BACKPACK_BROKER_KEY',
    description: 'Optional X-Broker-Key header sent with single order execution (none by default)',
    secret: true,
  },
  {
    key: 'baseUrl',
    env: 'BACKPACK_BASE_URL',
    description: 'REST base URL override',
    default: 'https://api.backpack.exchange',
    endpoint: { hosts: ['backpack.exchange'] },
  },
];
