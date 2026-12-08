import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  // 2oolkit's partner (referral) link, given by the owner on 2026-12-07; shown as one and listed in the README
  signup: { url: 'https://okx.com/join/TOOLKIT', partner: true },
  manage: 'https://www.okx.com/account/my-api',
  guide: 'https://www.okx.com/help/api-faq',
  steps: [
    'Log in → Profile → API → Create API key',
    'Name the key and set a Passphrase of your own (it cannot be recovered)',
    'Tick Read and Trade only. Never Withdraw',
    'Add your IP (a trading key without one is deleted after 14 unused days)',
    'Paste the API key, the Secret key and the Passphrase below',
  ],
};
