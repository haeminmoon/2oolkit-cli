import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  signup: { url: 'https://upbit.com/' },
  manage: 'https://upbit.com/mypage/open_api_management',
  guide: { ko: 'https://docs.upbit.com/kr/docs/api-key' },
  steps: {
    ko: [
      '업비트 앱에서 가입하고 고객확인과 2채널 인증을 마칩니다',
      'PC 웹에서 로그인 → 마이페이지 → Open API 관리로 갑니다',
      '자산조회·주문조회·주문하기만 체크합니다. 출금하기는 체크하지 않습니다',
      '이 컴퓨터의 공인 IP 주소를 입력하고(필수) 인증 후 발급합니다',
      'Access key와 Secret key를 복사합니다. Secret key는 이때만 보입니다',
    ],
    en: [
      'Sign up in the Upbit app and finish identity check and 2-channel auth',
      'On the PC website: log in → My Page (마이페이지) → Open API 관리',
      'Tick 자산조회, 주문조회 and 주문하기 only. Never 출금하기 (withdraw)',
      'Enter this computer\'s public IP address (required) and confirm',
      'Copy the Access key and the Secret key. The secret is shown once',
    ],
  },
};
