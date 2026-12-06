import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  // 2oolkit's partner (referral) link, given by the owner on 2026-12-07; shown as one and listed in the README
  signup: { url: 'https://okx.com/join/TOOLKIT', partner: true },
  manage: 'https://www.okx.com/account/my-api',
  guide: { en: 'https://www.okx.com/help/api-faq' },
  steps: {
    ko: [
      '로그인 → 프로필 → API → Create API key를 누릅니다',
      '이름을 적고 Passphrase를 직접 정합니다 (잊으면 복구할 수 없습니다)',
      '권한은 Read와 Trade만 켭니다. Withdraw는 켜지 않습니다',
      '내 IP를 등록합니다 (IP 없는 거래 키는 14일간 안 쓰면 삭제됩니다)',
      'API key, Secret key, Passphrase 세 값을 아래에 붙여넣습니다',
    ],
    en: [
      'Log in → Profile → API → Create API key',
      'Name the key and set a Passphrase of your own (it cannot be recovered)',
      'Tick Read and Trade only. Never Withdraw',
      'Add your IP (a trading key without one is deleted after 14 unused days)',
      'Paste the API key, the Secret key and the Passphrase below',
    ],
  },
};
