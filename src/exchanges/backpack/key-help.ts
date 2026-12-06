import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  // 2oolkit's partner (referral) link, given by the owner on 2026-12-07; shown as one and listed in the README
  signup: { url: 'https://backpack.exchange/signup?referral=2oolkit', partner: true },
  manage: 'https://backpack.exchange/settings/api-keys',
  guide: { en: 'https://support.backpack.exchange/exchange/api-and-developer-docs/generate-api-keys-for-backpack-exchange' },
  steps: {
    ko: [
      '웹사이트에서 로그인 → Settings → API Keys로 갑니다 (앱에서는 안 됩니다)',
      'New API Key를 누르고 이름과 계정을 고릅니다',
      'Public Key 칸은 비워 두고 Read Only는 끈 채로 Create를 누릅니다',
      'API key와 API secret을 복사해 아래에 붙여넣습니다',
      '출금 권한만 따로 끌 수는 없습니다. 출금 2단계 인증은 켜 둔 채로 두세요',
    ],
    en: [
      'Log in on the website → Settings → API Keys (not in the app)',
      'Press New API Key, name it and pick the account',
      'Leave Public Key empty and Read Only off, then press Create',
      'Copy the API key and the API secret and paste them below',
      'Withdrawals cannot be switched off for a key: keep two-factor for withdrawals on',
    ],
  },
};
