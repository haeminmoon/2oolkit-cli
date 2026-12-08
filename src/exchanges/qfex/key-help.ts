import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  signup: { url: 'https://www.qfex.com/signup' },
  manage: 'https://www.qfex.com/trade',
  guide: 'https://docs.qfex.com/api-reference/api-keys',
  steps: [
    'Sign in at qfex.com and press your profile (bottom right)',
    'Developer Settings → Generate public and secret API Keys',
    'Pick one account; tick Execute orders and the View permissions only',
    'Leave the withdrawal permissions unticked',
    'Copy the public key and the secret key now. The secret is shown once',
  ],
};
