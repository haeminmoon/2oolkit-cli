import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  signup: { url: 'https://www.bithumb.com/' },
  manage: 'https://www.bithumb.com/react/api-support/management-api',
  guide: 'https://support.bithumb.com/hc/ko/articles/52815899880345',
  steps: [
    'Sign up at Bithumb and finish the identity check and bank-account link',
    'On the PC website: log in → 계정관리 (account) → API 관리',
    'Select 자산조회, 주문조회 and 주문하기 only. Never 출금하기 (withdraw)',
    'Enter the IP addresses to allow (required) and press API Key 생성',
    'Copy the API Key and the Secret Key. The Secret Key is shown once',
  ],
};
