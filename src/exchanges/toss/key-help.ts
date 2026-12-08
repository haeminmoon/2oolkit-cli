import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  signup: { url: 'https://www.tossinvest.com/' },
  manage: 'https://www.tossinvest.com/open-api/landing',
  guide: 'https://developers.tossinvest.com/docs',
  steps: [
    'You need a Toss Securities account (age 19 or older)',
    'On a PC, log in to the Toss Securities website → 설정 (settings) → Open API',
    'Issue the client_id and the client_secret and copy them',
    'Under 허용 IP 관리 on the same screen, add this computer\'s public IP (required)',
  ],
};
