import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  // 2oolkit's partner (referral) link, given by the owner on 2026-12-07; shown as one and listed in the README
  signup: { url: 'https://omni.variational.io/?ref=2OOLKIT', partner: true },
  manage: 'https://omni.variational.io/api-keys',
  guide: { en: 'https://docs.variational.io/api-documentation/overview' },
  steps: {
    ko: [
      'omni.variational.io에서 지갑을 연결하고 로그인합니다',
      '메뉴의 API Keys를 엽니다. 메뉴가 없으면 아직 API가 열리지 않은 계정입니다',
      'Create API Key: 이름과 Days Valid(최대 180일)를 정하고 Allow Trading을 켭니다',
      'Authorize를 누른 뒤 버튼을 길게 눌러 Private Key를 표시합니다',
      '바로 복사합니다. 다시 볼 수 없습니다. 이 키로는 출금할 수 없습니다',
    ],
    en: [
      'Connect your wallet at omni.variational.io and sign in',
      'Open API Keys in the menu. No such entry? The API is not open for the account yet',
      'Create API Key: a name, Days Valid (180 at most), Allow Trading on',
      'Press Authorize, then press and hold to reveal the Private Key',
      'Copy it now: it is shown once. This key cannot withdraw',
    ],
  },
};
