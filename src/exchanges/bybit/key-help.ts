import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  signup: { url: 'https://www.bybit.com/en/register' },
  manage: 'https://www.bybit.com/app/user/api-management',
  guide: { en: 'https://www.bybit.com/en/help-center/article/How-to-create-your-API-key' },
  steps: {
    ko: [
      '웹사이트에서 로그인합니다 (앱에서는 키를 만들 수 없습니다)',
      '프로필 아이콘 → API → Create New Key → System-generated API Keys',
      'Read-Write를 고르고 내 IP를 등록합니다 (IP가 없으면 3개월 뒤 만료)',
      '거래 권한(Orders, Positions, Trade)만 켭니다. Withdrawal은 켜지 않습니다',
      'API Key와 Secret을 복사합니다. Secret은 이때만 보입니다',
    ],
    en: [
      'Log in on the website (keys cannot be created in the app)',
      'Profile icon → API → Create New Key → System-generated API Keys',
      'Choose Read-Write and bind your IP (without one the key expires in 3 months)',
      'Tick trading only (Orders, Positions, Trade). Never Withdrawal',
      'Copy the API Key and the Secret. The Secret is shown once',
    ],
  },
};
