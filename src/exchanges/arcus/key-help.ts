import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  signup: { url: 'https://app.arcus.xyz/' },
  manage: 'https://app.arcus.xyz/api-keys',
  guide: { en: 'https://docs.arcus.xyz/guides/rest-trading#step-2-get-an-api-key' },
  steps: {
    ko: [
      'app.arcus.xyz/api-keys를 열고 거래할 지갑을 연결합니다',
      '이름을 적고 Generate를 누릅니다',
      'API Signing Key를 바로 복사합니다. 한 번만 보이고 복구할 수 없습니다',
      'Subaccount는 0, Days Valid는 최대 180일까지 정하고 Authorize를 누릅니다',
      'API Key와 연결한 지갑 주소(0x…)도 함께 아래에 넣습니다',
    ],
    en: [
      'Open app.arcus.xyz/api-keys and connect the wallet you trade with',
      'Enter a name and press Generate',
      'Copy the API Signing Key now. It is shown once and cannot be recovered',
      'Keep Subaccount 0, set Days Valid (180 at most) and press Authorize',
      'Also enter the API Key and the wallet address (0x…) below',
    ],
  },
};
