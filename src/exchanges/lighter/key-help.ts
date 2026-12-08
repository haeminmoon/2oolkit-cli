import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  // 2oolkit's partner (referral) link, given by the owner on 2026-12-07; shown as one and listed in the README
  signup: { url: 'https://app.lighter.xyz/trade/ETH?referral=KA57Q5EFMCXM', partner: true },
  manage: 'https://app.lighter.xyz/apikeys',
  guide: 'https://docs.lighter.xyz/developers/integration-guides/api-keys',
  steps: [
    'Connect your wallet at app.lighter.xyz and make a first deposit',
    'Open app.lighter.xyz/apikeys and create a new API key',
    'Give it an API key index from 4 to 254, generate, and sign in your wallet',
    'Copy the private key shown (not your wallet\'s key) and that index',
    'Also enter your account index (the number after #) from the same page',
  ],
};
