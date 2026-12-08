import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  // 2oolkit's partner (referral) link, given by the owner on 2026-12-07; shown as one and listed in the README
  signup: { url: 'https://omni.variational.io/?ref=2OOLKIT', partner: true },
  manage: 'https://omni.variational.io/api-keys',
  guide: 'https://docs.variational.io/api-documentation/overview',
  steps: [
    'Connect your wallet at omni.variational.io and sign in',
    'Open API Keys in the menu. No such entry? The API is not open for the account yet',
    'Create API Key: a name, Days Valid (180 at most), Allow Trading on',
    'Press Authorize, then press and hold to reveal the Private Key',
    'Copy it now: it is shown once. This key cannot withdraw',
  ],
};
