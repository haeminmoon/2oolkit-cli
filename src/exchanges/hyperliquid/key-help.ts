import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  // 2oolkit's partner (referral) link, given by the owner on 2026-12-07; shown as one and listed in the README
  signup: { url: 'https://app.hyperliquid.xyz/join/2OOLKIT', partner: true },
  manage: 'https://app.hyperliquid.xyz/API',
  guide: { en: 'https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets' },
  steps: {
    ko: [
      'app.hyperliquid.xyz에서 지갑을 연결하고 입금합니다',
      'app.hyperliquid.xyz/API에서 이름을 적고 생성을 누릅니다',
      'API 지갑 승인을 누르고 유효 일수를 정합니다 (최대 180일)',
      '마지막 승인을 누르기 전에 화면에 나온 개인 키를 복사합니다',
      '그 키와 내 메인 지갑 주소를 아래에 넣습니다. 이 키로는 출금할 수 없습니다',
    ],
    en: [
      'Connect your wallet at app.hyperliquid.xyz and deposit funds',
      'Open app.hyperliquid.xyz/API, type a name and press Generate',
      'Press Authorize API Wallet and set Days Valid (180 at most)',
      'Copy the private key shown there before the final Authorize',
      'Enter that key and your main wallet address below. This key cannot withdraw',
    ],
  },
};
