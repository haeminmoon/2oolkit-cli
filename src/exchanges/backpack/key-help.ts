import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  // 2oolkit's partner (referral) link, given by the owner on 2026-12-07; shown as one and listed in the README
  signup: { url: 'https://backpack.exchange/signup?referral=2oolkit', partner: true },
  manage: 'https://backpack.exchange/settings/api-keys',
  guide: 'https://support.backpack.exchange/exchange/api-and-developer-docs/generate-api-keys-for-backpack-exchange',
  steps: [
    'Log in on the website → Settings → API Keys (not in the app)',
    'Press New API Key, name it and pick the account',
    'Leave Public Key empty and Read Only off, then press Create',
    'Copy the API key and the API secret and paste them below',
    'Withdrawals cannot be switched off for a key: keep two-factor for withdrawals on',
  ],
};
