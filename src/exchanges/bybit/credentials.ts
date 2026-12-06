import type { CredentialSpec } from '../../core/types';

/** Bybit's own domains and those of its regional and partner sites, as listed in its API documentation. */
const BYBIT_HOSTS = ['bybit.com', 'bytick.com', 'bybit.ae', 'bybit.eu', 'bybit.id', 'bybit.kz', 'bybit.tr', 'bybit.nl', 'bybitgeorgia.ge', 'manepa.jp', 'spark-fintech.com'];

export const BYBIT_CREDENTIALS: CredentialSpec[] = [
  { key: 'apiKey', env: 'BYBIT_API_KEY', description: 'API key', required: true },
  {
    key: 'secretKey',
    env: 'BYBIT_SECRET_KEY',
    description: 'API secret (HMAC) or RSA private key PEM for self-generated keys (literal \\n accepted)',
    required: true,
    secret: true,
  },
  { key: 'env', env: 'BYBIT_ENV', description: 'mainnet | testnet | demo', default: 'mainnet' },
  { key: 'testnet', env: 'BYBIT_TESTNET', description: 'legacy bot flag: "true" selects testnet when env is not set' },
  { key: 'baseUrl', env: 'BYBIT_BASE_URL', description: 'REST host override (e.g. https://api.bytick.com, https://api.bybit.tr)', endpoint: { hosts: BYBIT_HOSTS } },
  { key: 'wsHost', env: 'BYBIT_WS_HOST', description: 'WebSocket host override (e.g. wss://stream.bybit.tr)', endpoint: { hosts: BYBIT_HOSTS } },
  { key: 'recvWindow', env: 'BYBIT_RECV_WINDOW', description: 'X-BAPI-RECV-WINDOW in ms', default: '10000' },
];
