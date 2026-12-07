import type { CredentialSpec } from '../../core/types';
import { DEFAULT_BUILDER_CODE, DEFAULT_BUILDER_MAX_FEE_RATE } from './constants';

/**
 * None is marked `required`: reads need only an address, signing needs either the wallet key or an agent key —
 * the CLI validates per command.
 */
export const PACIFICA_CREDENTIALS: CredentialSpec[] = [
  {
    key: 'privateKey',
    label: 'Wallet Private Key',
    env: 'PACIFICA_WALLET_PRIVATE_KEY',
    description: 'Base58 Solana secret key of the account (signs requests; needed for agent binding, subaccounts, deposits)',
    secret: true,
  },
  {
    key: 'account',
    label: 'Account Address',
    env: 'PACIFICA_WALLET_ADDRESS',
    description: 'Account address (main or subaccount); derived from privateKey when unset',
  },
  {
    key: 'agentPrivateKey',
    env: 'PACIFICA_AGENT_PRIVATE_KEY',
    description: 'Base58 secret key of an API agent wallet bound to the account (signs instead of privateKey)',
    secret: true,
  },
  {
    key: 'apiKey',
    env: 'PACIFICA_API_KEY',
    description: 'API config key sent as PF-API-KEY (higher rate limits; required for the account-liquidations stream)',
    secret: true,
  },
  { key: 'env', env: 'PACIFICA_ENV', description: 'mainnet | testnet', default: 'mainnet' },
  {
    key: 'builderCode',
    env: 'PACIFICA_BUILDER_CODE',
    description: 'Builder code attached to orders (approve it once with `account builder-approve`; "none" disables)',
    default: DEFAULT_BUILDER_CODE,
  },
  {
    key: 'builderFeeRate',
    env: 'PACIFICA_BUILDER_FEE_RATE',
    description: 'Per-order builder fee rate sent with the builder code, as a fraction (0.0001 = 1 bp). Unset: 0.0001 with the default code, the code’s own rate with any other',
  },
  {
    key: 'builderMaxFeeRate',
    env: 'PACIFICA_BUILDER_MAX_FEE_RATE',
    description: 'Max fee rate approved by `account builder-approve`, as a fraction (0.0001 = 1 bp)',
    default: DEFAULT_BUILDER_MAX_FEE_RATE,
  },
  {
    key: 'solanaRpcUrl',
    env: 'PACIFICA_SOLANA_RPC_URL',
    description: 'Solana RPC for on-chain deposits (default: public mainnet-beta / devnet). The address of an RPC provider usually carries its API key, so it is kept and shown like a key',
    secret: true,
    endpoint: { hosts: 'any' },
  },
];
