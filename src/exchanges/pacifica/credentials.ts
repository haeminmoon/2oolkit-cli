import type { CredentialSpec } from '../../core/types';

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
    description: 'Builder code to attach to perp orders, for an account that uses one (approve it first with `account builder-approve`). Unset (or `none`): no code is attached',
  },
  {
    key: 'builderFeeRate',
    env: 'PACIFICA_BUILDER_FEE_RATE',
    description: 'Per-order builder fee rate sent with the builderCode setting’s code, as a fraction below 1 (0.0001 = 1 bp). Unset: the code’s own rate',
  },
  {
    key: 'builderMaxFeeRate',
    env: 'PACIFICA_BUILDER_MAX_FEE_RATE',
    description: 'Max fee rate `account builder-approve` approves for the builderCode setting’s code when --max-fee-rate is not given (never for another code), as a fraction below 1 (0.0001 = 1 bp)',
  },
  {
    key: 'solanaRpcUrl',
    env: 'PACIFICA_SOLANA_RPC_URL',
    description: 'Solana RPC for on-chain deposits (default: public mainnet-beta / devnet). The address of an RPC provider usually carries its API key, so it is kept and shown like a key',
    secret: true,
    endpoint: { hosts: 'any' },
  },
];
