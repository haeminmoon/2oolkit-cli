import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  // 2oolkit's partner (referral) link, given by the owner on 2026-12-07; shown as one and listed in the README
  signup: { url: 'https://app.hyperliquid.xyz/join/2OOLKIT', partner: true },
  manage: 'https://app.hyperliquid.xyz/API',
  guide: 'https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets',
  steps: [
    'Connect your wallet at app.hyperliquid.xyz and deposit funds',
    'Open app.hyperliquid.xyz/API, type a name and press Generate',
    'Press Authorize API Wallet and set Days Valid (180 at most)',
    'Copy the private key shown there before the final Authorize',
    'Enter that key and your main wallet address below. This key cannot withdraw',
  ],
};
