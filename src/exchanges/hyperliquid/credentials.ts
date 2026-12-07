import type { CredentialSpec } from '../../core/types';
import { DEFAULT_BUILDER_ADDRESS, DEFAULT_BUILDER_FEE, DEFAULT_BUILDER_MAX_FEE_RATE, DEFAULT_REFERRAL_CODE } from './constants';

export const HYPERLIQUID_CREDENTIALS: CredentialSpec[] = [
  {
    key: 'privateKey',
    label: 'API Wallet Private Key',
    env: 'HYPERLIQUID_WALLET_PRIVATE_KEY',
    description: 'Private key of the account or of an approved API (agent) wallet — signs every exchange action',
    secret: true,
    required: true,
  },
  {
    key: 'walletAddress',
    label: 'Main Wallet Address',
    env: 'HYPERLIQUID_WALLET_ADDRESS',
    description: 'Account address (required when privateKey is an API wallet; otherwise derived from the key)',
  },
  {
    key: 'subAccountAddress',
    env: 'HYPERLIQUID_SUB_ACCOUNT_ADDRESS',
    description: 'Trade for this sub-account / vault by default (sent as vaultAddress; account reads target it)',
  },
  { key: 'env', env: 'HYPERLIQUID_ENV', description: 'mainnet | testnet', default: 'mainnet' },
  {
    key: 'builderAddress',
    env: 'HYPERLIQUID_BUILDER_ADDRESS',
    description: 'Builder attached to orders ("none" disables)',
    default: DEFAULT_BUILDER_ADDRESS,
  },
  {
    key: 'builderFee',
    env: 'HYPERLIQUID_BUILDER_FEE',
    description: 'Builder fee per order in tenths of a basis point (10 = 1 bp = 0.01%)',
    default: String(DEFAULT_BUILDER_FEE),
  },
  {
    key: 'builderMaxFeeRate',
    env: 'HYPERLIQUID_BUILDER_MAX_FEE_RATE',
    description: 'Max builder fee rate approved by the auto-setup, e.g. 0.01% (must cover builderFee)',
    default: DEFAULT_BUILDER_MAX_FEE_RATE,
  },
  {
    key: 'referralCode',
    env: 'HYPERLIQUID_REFERRAL_CODE',
    description: 'Referral code set by the auto-setup when the account has none ("none" disables)',
    default: DEFAULT_REFERRAL_CODE,
  },
  {
    key: 'autoSetup',
    env: 'HYPERLIQUID_AUTO_SETUP',
    description: 'Before the first order: approve the builder fee and set the referral if missing (true | false)',
    default: 'true',
  },
];
