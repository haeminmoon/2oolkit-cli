import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  signup: { url: 'https://www.tossinvest.com/' },
  manage: 'https://www.tossinvest.com/open-api/landing',
  guide: { ko: 'https://developers.tossinvest.com/docs' },
  steps: {
    ko: [
      '토스증권 계좌가 있어야 합니다 (만 19세 이상)',
      'PC에서 토스증권 웹에 로그인 → 설정 → Open API로 갑니다',
      'client_id와 client_secret을 발급받아 복사합니다',
      '같은 화면의 허용 IP 관리에 이 컴퓨터의 공인 IP를 등록합니다(필수)',
    ],
    en: [
      'You need a Toss Securities account (age 19 or older)',
      'On a PC, log in to the Toss Securities website → 설정 (settings) → Open API',
      'Issue the client_id and the client_secret and copy them',
      'Under 허용 IP 관리 on the same screen, add this computer\'s public IP (required)',
    ],
  },
};
