import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  signup: { url: 'https://accounts.binance.com/en/register' },
  manage: 'https://www.binance.com/en/my/settings/api-management',
  guide: { en: 'https://www.binance.com/en/support/faq/how-to-create-api-keys-on-binance-360002502072' },
  steps: {
    ko: [
      '본인인증과 2단계 인증을 마친 계정으로 로그인합니다',
      '프로필 → Account → API Management → Create API를 누릅니다',
      'System generated(HMAC)를 고르고, 신뢰할 IP에 내 IP를 등록합니다',
      'Enable Reading과 거래 권한만 켭니다. 출금 권한은 켜지 않습니다',
      'API Key와 Secret Key를 복사해 아래에 붙여넣습니다',
    ],
    en: [
      'Log in with an account that has passed identity verification and 2FA',
      'Profile → Account → API Management → Create API',
      'Choose System generated (HMAC) and add your IP to the trusted IPs',
      'Enable Reading and trading only. Leave withdrawals off',
      'Copy the API Key and the Secret Key and paste them below',
    ],
  },
};
