import type { CredentialSpec } from '../../core/types';
import { DEFAULT_KEY_LABEL } from './constants';

/**
 * Nothing is globally required: reads need only an address, trading needs secretKey (or walletPrivateKey to derive
 * it), key management / withdraw / transfer need walletPrivateKey. Commands check what they need and say which key
 * is missing.
 */
export const ARCUS_CREDENTIALS: CredentialSpec[] = [
  {
    key: 'secretKey',
    label: 'API Signing Key',
    env: 'ARCUS_SECRET_KEY',
    description: 'Ed25519 API secret (64-hex seed). Optional when walletPrivateKey is set (a key is derived from it)',
    secret: true,
  },
  {
    key: 'apiKey',
    env: 'ARCUS_API_KEY',
    description: 'Ed25519 API key (64-hex public key). Optional — derived from secretKey',
  },
  {
    key: 'walletPrivateKey',
    env: 'ARCUS_WALLET_PRIVATE_KEY',
    description: 'Master wallet private key (0x + 64 hex): createApiKey/revokeApiKey, withdraw, transfer, key derivation',
    secret: true,
  },
  {
    key: 'address',
    label: 'Wallet Address',
    env: 'ARCUS_ADDRESS',
    description: 'Master Ethereum address (derived from walletPrivateKey when unset; enough for read-only use)',
  },
  { key: 'accountIndex', env: 'ARCUS_ACCOUNT_INDEX', description: 'Subaccount index 0-9', default: '0' },
  { key: 'keyLabel', env: 'ARCUS_KEY_LABEL', description: 'Label for wallet-derived API keys (bump to rotate)', default: DEFAULT_KEY_LABEL },
  { key: 'testnet', env: 'ARCUS_TESTNET', description: 'true = api.testnet.arcus.xyz', default: 'false' },
];
