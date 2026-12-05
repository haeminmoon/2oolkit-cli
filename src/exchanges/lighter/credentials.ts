import type { CredentialSpec } from '../../core/types';

export const LIGHTER_CREDENTIALS: CredentialSpec[] = [
  {
    key: 'apiPrivateKey',
    env: 'LIGHTER_API_PRIVATE_KEY',
    description:
      'API private key — 80 hex chars (Schnorr) or 64 hex chars (secp256k1 ECDSA key; testnet now, mainnet per docs "coming soon"). Not the Ethereum wallet key — signs transactions and auth tokens',
    secret: true,
    required: true,
  },
  {
    key: 'accountIndex',
    env: 'LIGHTER_ACCOUNT_INDEX',
    description: 'Account index (master or sub-account; find it with `lighter account list --l1 <address>`)',
    required: true,
  },
  { key: 'apiKeyIndex', env: 'LIGHTER_API_KEY_INDEX', description: 'API key index 4-254 (0-3 are reserved for the Lighter apps)', required: true },
  {
    key: 'ethPrivateKey',
    env: 'LIGHTER_ETH_PRIVATE_KEY',
    description:
      'Optional L1 wallet key: API-key registration, transfers to other owners, fast withdrawals, integrator approvals with fees, API-key restrictions',
    secret: true,
  },
  {
    key: 'authToken',
    env: 'LIGHTER_AUTH_TOKEN',
    description: 'Optional read-only token (ro:…) for private reads without an API private key',
    secret: true,
  },
  { key: 'env', env: 'LIGHTER_ENV', description: 'mainnet | testnet | rh | rh-testnet (Robinhood Chain)', default: 'mainnet' },
  {
    key: 'integratorAccountIndex',
    env: 'LIGHTER_INTEGRATOR_ACCOUNT_INDEX',
    description: 'Optional partner attribution account added to orders (no default)',
  },
  { key: 'integratorTakerFee', env: 'LIGHTER_INTEGRATOR_TAKER_FEE', description: 'Optional partner taker fee (1e6 = 100%; needs an approval)' },
  { key: 'integratorMakerFee', env: 'LIGHTER_INTEGRATOR_MAKER_FEE', description: 'Optional partner maker fee (1e6 = 100%; needs an approval)' },
];
