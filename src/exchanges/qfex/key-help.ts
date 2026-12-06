import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  signup: { url: 'https://www.qfex.com/signup' },
  manage: 'https://www.qfex.com/trade',
  guide: { en: 'https://docs.qfex.com/api-reference/api-keys' },
  steps: {
    ko: [
      'qfex.com에 로그인하고 오른쪽 아래 프로필을 누릅니다',
      'Developer Settings → Generate public and secret API Keys를 누릅니다',
      '계정 하나를 고르고 Execute orders와 View 권한만 체크합니다',
      '출금 권한은 체크하지 않습니다',
      'public key와 secret key를 바로 복사합니다. secret은 한 번만 보입니다',
    ],
    en: [
      'Sign in at qfex.com and press your profile (bottom right)',
      'Developer Settings → Generate public and secret API Keys',
      'Pick one account; tick Execute orders and the View permissions only',
      'Leave the withdrawal permissions unticked',
      'Copy the public key and the secret key now. The secret is shown once',
    ],
  },
};
