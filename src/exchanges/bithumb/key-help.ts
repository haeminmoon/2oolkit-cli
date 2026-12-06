import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  signup: { url: 'https://www.bithumb.com/' },
  manage: 'https://www.bithumb.com/react/api-support/management-api',
  guide: { ko: 'https://support.bithumb.com/hc/ko/articles/52815899880345' },
  steps: {
    ko: [
      '빗썸에 가입하고 고객확인과 실명계좌 등록을 마칩니다',
      'PC 웹에서 로그인 → 계정관리 → API 관리로 갑니다',
      '자산조회·주문조회·주문하기만 선택합니다. 출금하기는 선택하지 않습니다',
      '허용할 IP를 입력하고(필수) API Key 생성을 누릅니다',
      'API Key와 Secret Key를 복사합니다. Secret Key는 이때만 보입니다',
    ],
    en: [
      'Sign up at Bithumb and finish the identity check and bank-account link',
      'On the PC website: log in → 계정관리 (account) → API 관리',
      'Select 자산조회, 주문조회 and 주문하기 only. Never 출금하기 (withdraw)',
      'Enter the IP addresses to allow (required) and press API Key 생성',
      'Copy the API Key and the Secret Key. The Secret Key is shown once',
    ],
  },
};
