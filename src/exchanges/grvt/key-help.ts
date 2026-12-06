import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  // 2oolkit's partner (referral) link, given by the owner on 2026-12-07; shown as one and listed in the README
  signup: { url: 'https://grvt.io/exchange/sign-up?ref=2OOLKIT', partner: true },
  manage: 'https://grvt.io/exchange/account/api-keys',
  guide: { en: 'https://help.grvt.io/en/articles/9636561-how-do-i-generate-an-api-key' },
  steps: {
    ko: [
      'grvt.io에 로그인 → 오른쪽 위 계정 아이콘 → API Keys를 엽니다',
      'Create를 누르고 거래할 Trading Account를 고른 뒤 Generate를 선택합니다',
      '권한은 Trade만 켭니다. Transfer는 켜지 않습니다',
      'API Key와 Secret Private Key를 바로 복사합니다. 다시 볼 수 없습니다',
      'Sub account ID 칸에는 그 Trading Account의 ID(숫자)를 넣습니다',
    ],
    en: [
      'Log in at grvt.io → account icon (top right) → API Keys',
      'Press Create, pick the Trading Account to trade with, choose Generate',
      'Permission: Trade only. Leave Transfer off',
      'Copy the API Key and the Secret Private Key now. They are shown once',
      'For Sub account ID, enter the ID (a number) of that Trading Account',
    ],
  },
};
