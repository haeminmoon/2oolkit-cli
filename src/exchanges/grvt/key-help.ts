import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  // 2oolkit's partner (referral) link, given by the owner on 2026-12-07; shown as one and listed in the README
  signup: { url: 'https://grvt.io/exchange/sign-up?ref=2OOLKIT', partner: true },
  manage: 'https://grvt.io/exchange/account/api-keys',
  guide: 'https://help.grvt.io/en/articles/9636561-how-do-i-generate-an-api-key',
  steps: [
    'Log in at grvt.io → account icon (top right) → API Keys',
    'Press Create, pick the Trading Account to trade with, choose Generate',
    'Permission: Trade only. Leave Transfer off',
    'Copy the API Key and the Secret Private Key now. They are shown once',
    'For Sub account ID, enter the ID (a number) of that Trading Account',
  ],
};
