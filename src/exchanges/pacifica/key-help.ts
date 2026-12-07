import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  // 2oolkit's partner (referral) link, given by the owner on 2026-12-07; shown as one and listed in the README
  signup: { url: 'https://app.pacifica.fi?referral=2oolkit', partner: true },
  manage: 'https://app.pacifica.fi/apikey',
  guide: { en: 'https://docs.pacifica.fi/api-documentation/api/signing/api-agent-keys' },
  steps: {
    ko: [
      'app.pacifica.fi에서 솔라나 지갑을 연결하고 USDC를 입금합니다',
      'app.pacifica.fi/apikey에서 Create API Key를 누릅니다',
      '표시된 Private Key를 복사해 보관합니다. 잃어버리면 복구할 수 없습니다',
      '그 키를 Agent Private Key 칸에, 지갑 주소를 Account Address 칸에 넣습니다',
      'Wallet Private Key 칸은 비워 둬도 됩니다 (지갑 자체의 개인 키)',
    ],
    en: [
      'Connect a Solana wallet at app.pacifica.fi and deposit USDC',
      'Open app.pacifica.fi/apikey and press Create API Key',
      'Copy the Private Key and keep it. It cannot be recovered',
      'Enter it as Agent Private Key, and your wallet address as Account Address',
      'Wallet Private Key can stay empty (it is the key of the wallet itself)',
    ],
  },
};
