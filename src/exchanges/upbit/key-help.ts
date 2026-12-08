import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  signup: { url: 'https://upbit.com/' },
  manage: 'https://upbit.com/mypage/open_api_management',
  guide: 'https://docs.upbit.com/kr/docs/api-key',
  steps: [
    'Sign up in the Upbit app and finish identity check and 2-channel auth',
    'On the PC website: log in → My Page (마이페이지) → Open API 관리',
    'Tick 자산조회, 주문조회 and 주문하기 only. Never 출금하기 (withdraw)',
    'Enter this computer\'s public IP address (required) and confirm',
    'Copy the Access key and the Secret key. The secret is shown once',
  ],
};
