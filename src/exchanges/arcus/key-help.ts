import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  signup: { url: 'https://app.arcus.xyz/' },
  manage: 'https://app.arcus.xyz/api-keys',
  guide: 'https://docs.arcus.xyz/guides/rest-trading#step-2-get-an-api-key',
  steps: [
    'Open app.arcus.xyz/api-keys and connect the wallet you trade with',
    'Enter a name and press Generate',
    'Copy the API Signing Key now. It is shown once and cannot be recovered',
    'Keep Subaccount 0, set Days Valid (180 at most) and press Authorize',
    'Also enter the API Key and the wallet address (0x…) below',
  ],
};
