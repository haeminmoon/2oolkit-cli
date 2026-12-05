import type { CredentialSpec } from '../../core/types';

/**
 * Binance supports HMAC, RSA and Ed25519 API keys. Set `apiKey` plus either `secretKey` (HMAC) or a PKCS#8
 * PEM private key (`privateKey` inline, or `privateKeyPath`) for RSA / Ed25519 keys.
 * `futures*` optionally give USDⓈ-M / COIN-M their own key (needed with env testnet, where Spot Testnet and the
 * futures demo hosts issue different keys; env demo uses one Demo Trading key for both).
 */
export const BINANCE_CREDENTIALS: CredentialSpec[] = [
  { key: 'apiKey', env: 'BINANCE_API_KEY', description: 'API key', required: true },
  { key: 'secretKey', env: 'BINANCE_SECRET_KEY', description: 'HMAC secret key (HMAC API keys)', secret: true },
  { key: 'privateKey', env: 'BINANCE_PRIVATE_KEY', description: 'PKCS#8 PEM private key, inline (RSA / Ed25519 API keys)', secret: true },
  { key: 'privateKeyPath', env: 'BINANCE_PRIVATE_KEY_PATH', description: 'path to the PEM private key file (RSA / Ed25519 API keys)' },
  { key: 'privateKeyPassphrase', env: 'BINANCE_PRIVATE_KEY_PASSPHRASE', description: 'passphrase of an encrypted PEM private key', secret: true },
  {
    key: 'futuresApiKey',
    env: 'BINANCE_FUTURES_API_KEY',
    description: 'optional key for USDⓈ-M / COIN-M only (env testnet: spot uses testnet.binance.vision keys, futures need a demo.binance.com key)',
  },
  { key: 'futuresSecretKey', env: 'BINANCE_FUTURES_SECRET_KEY', description: 'HMAC secret of futuresApiKey', secret: true },
  { key: 'futuresPrivateKey', env: 'BINANCE_FUTURES_PRIVATE_KEY', description: 'PKCS#8 PEM private key of futuresApiKey (RSA / Ed25519), inline', secret: true },
  { key: 'futuresPrivateKeyPath', env: 'BINANCE_FUTURES_PRIVATE_KEY_PATH', description: 'path to the PEM private key of futuresApiKey' },
  { key: 'env', env: 'BINANCE_ENV', description: 'prod | testnet | demo', default: 'prod' },
  { key: 'recvWindow', env: 'BINANCE_RECV_WINDOW', description: 'recvWindow (ms) for signed requests, max 60000 (server default 5000)' },
  { key: 'syncTime', env: 'BINANCE_SYNC_TIME', description: 'true = fetch server time before the first signed request and offset timestamps', default: 'false' },
];
