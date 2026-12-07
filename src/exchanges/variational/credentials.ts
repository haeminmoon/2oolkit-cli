import type { CredentialSpec } from '../../core/types';

/**
 * Omni API keys are Ed25519 key pairs created in the Omni web app (scope `read`, optionally `trade`).
 * A key is registered in one deployment, so `env` must match where it was created.
 */
export const VARIATIONAL_CREDENTIALS: CredentialSpec[] = [
  {
    key: 'apiSecret',
    label: 'Private Key',
    env: 'VARIATIONAL_API_SECRET',
    description: 'Omni API private key (32-byte Ed25519 seed, hex)',
    required: true,
    secret: true,
  },
  {
    key: 'apiKey',
    env: 'VARIATIONAL_API_KEY',
    description: 'Omni API public key (0x + 64 hex); optional, derived from apiSecret and checked when set',
  },
  {
    key: 'env',
    env: 'VARIATIONAL_ENV',
    description: 'Deployment the key belongs to: mainnet | testnet',
    default: 'mainnet',
  },
];
