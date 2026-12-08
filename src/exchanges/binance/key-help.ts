import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  signup: { url: 'https://accounts.binance.com/en/register' },
  manage: 'https://www.binance.com/en/my/settings/api-management',
  guide: 'https://www.binance.com/en/support/faq/how-to-create-api-keys-on-binance-360002502072',
  steps: [
    'Log in with an account that has passed identity verification and 2FA',
    'Profile → Account → API Management → Create API',
    'Choose System generated (HMAC) and add your IP to the trusted IPs',
    'Enable Reading and trading only. Leave withdrawals off',
    'Copy the API Key and the Secret Key and paste them below',
  ],
};
