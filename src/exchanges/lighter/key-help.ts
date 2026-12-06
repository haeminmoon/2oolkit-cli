import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  // 2oolkit's partner (referral) link, given by the owner on 2026-12-07; shown as one and listed in the README
  signup: { url: 'https://app.lighter.xyz/trade/ETH?referral=KA57Q5EFMCXM', partner: true },
  manage: 'https://app.lighter.xyz/apikeys',
  guide: { en: 'https://docs.lighter.xyz/developers/integration-guides/api-keys' },
  steps: {
    ko: [
      'app.lighter.xyz에서 지갑을 연결하고 첫 입금을 합니다',
      'app.lighter.xyz/apikeys에서 API 키를 새로 만듭니다',
      'API key index에 4~254 사이 숫자를 넣고 만든 뒤 지갑에서 서명합니다',
      '표시된 private key(지갑 키가 아닙니다)와 그 index를 복사합니다',
      '같은 화면의 account index(# 뒤 숫자)도 아래에 넣습니다',
    ],
    en: [
      'Connect your wallet at app.lighter.xyz and make a first deposit',
      'Open app.lighter.xyz/apikeys and create a new API key',
      'Give it an API key index from 4 to 254, generate, and sign in your wallet',
      'Copy the private key shown (not your wallet\'s key) and that index',
      'Also enter your account index (the number after #) from the same page',
    ],
  },
};
