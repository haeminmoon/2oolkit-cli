import type { CredentialSpec } from '../../core/types';
import { DEFAULT_BROKER } from './constants';

export const GRVT_CREDENTIALS: CredentialSpec[] = [
  { key: 'apiKey', env: 'GRVT_API_KEY', description: 'API key (login → session cookie; not needed with login=wallet)', required: true, secret: true },
  {
    key: 'apiSecret',
    label: 'Secret Private Key',
    env: 'GRVT_SECRET_KEY',
    description: "Private key of the API key's signer (EIP-712 order/transfer signing)",
    required: true,
    secret: true,
  },
  { key: 'subAccountId', env: 'GRVT_SUB_ACCOUNT_ID', description: 'Default trading account (sub account id)' },
  { key: 'env', env: 'GRVT_ENV', description: 'Environment: prod | testnet', default: 'prod' },
  {
    key: 'login',
    env: 'GRVT_LOGIN',
    description: 'Login method: api_key (default) | wallet (WalletLogin signed by the signing key; wallet must be registered)',
    default: 'api_key',
  },
  {
    key: 'broker',
    env: 'GRVT_BROKER',
    description: 'metadata.broker tag attached to orders (none = omit; documented BrokerTags: COIN_ROUTES, ALERTATRON, ORIGAMI)',
    default: DEFAULT_BROKER,
  },
  { key: 'builder', env: 'GRVT_BUILDER', description: 'Builder main account id attached to orders (optional)' },
  { key: 'builderFee', env: 'GRVT_BUILDER_FEE', description: 'Builder fee in percent, e.g. 0.001 (with builder)' },
];
