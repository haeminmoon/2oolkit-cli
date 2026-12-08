import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  signup: { url: 'https://www.bybit.com/en/register' },
  manage: 'https://www.bybit.com/app/user/api-management',
  guide: 'https://www.bybit.com/en/help-center/article/How-to-create-your-API-key',
  steps: [
    'Log in on the website (keys cannot be created in the app)',
    'Profile icon → API → Create New Key → System-generated API Keys',
    'Choose Read-Write and bind your IP (without one the key expires in 3 months)',
    'Tick trading only (Orders, Positions, Trade). Never Withdrawal',
    'Copy the API Key and the Secret. The Secret is shown once',
  ],
};
