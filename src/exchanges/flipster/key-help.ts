import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  // 2oolkit's partner (referral) link, given by the owner on 2026-12-07; shown as one and listed in the README
  signup: { url: 'https://flipster.io/signin?referral_code=2OOLKIT', partner: true },
  manage: 'https://flipster.io/user/account/api-management',
  guide: 'https://api-docs.flipster.io/quick-tutorial',
  steps: [
    'Log in at flipster.io → account → API management',
    'No such menu? API access is not open for the account yet: ask Support',
    'Give the key read and trade permissions only',
    'Copy the API key and the Secret key and paste them below',
  ],
};
