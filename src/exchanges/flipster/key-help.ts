import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  // 2oolkit's partner (referral) link, given by the owner on 2026-12-07; shown as one and listed in the README
  signup: { url: 'https://flipster.io/signin?referral_code=2OOLKIT', partner: true },
  manage: 'https://flipster.io/user/account/api-management',
  guide: { en: 'https://api-docs.flipster.io/quick-tutorial' },
  steps: {
    ko: [
      'flipster.io에 로그인 → 계정 → API management로 갑니다',
      '메뉴가 없으면 API가 아직 열리지 않은 계정입니다. 고객센터에 신청하세요',
      '키를 만들 때 조회와 거래 권한만 고릅니다',
      'API key와 Secret key를 복사해 아래에 붙여넣습니다',
    ],
    en: [
      'Log in at flipster.io → account → API management',
      'No such menu? API access is not open for the account yet: ask Support',
      'Give the key read and trade permissions only',
      'Copy the API key and the Secret key and paste them below',
    ],
  },
};
