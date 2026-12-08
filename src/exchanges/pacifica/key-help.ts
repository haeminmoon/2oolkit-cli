import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  // 2oolkit's partner (referral) link, given by the owner on 2026-12-07; shown as one and listed in the README
  signup: { url: 'https://app.pacifica.fi?referral=2oolkit', partner: true },
  manage: 'https://app.pacifica.fi/apikey',
  guide: 'https://docs.pacifica.fi/api-documentation/api/signing/api-agent-keys',
  steps: [
    'Connect a Solana wallet at app.pacifica.fi and deposit USDC',
    'Open app.pacifica.fi/apikey and press Create API Key',
    'Copy the Private Key and keep it. It cannot be recovered',
    'Enter it as Agent Private Key, and your wallet address as Account Address',
    'Wallet Private Key can stay empty (it is the key of the wallet itself)',
  ],
};
