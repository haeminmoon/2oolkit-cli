import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  signup: { url: 'https://www.kiwoom.com/h/customer/acctopen/VAcctOpenInfoView' },
  manage: 'https://openapi.kiwoom.com/mgmt/VOpenApiRegView',
  guide: { ko: 'https://openapi.kiwoom.com/intro/serviceInfo' },
  steps: {
    ko: [
      '키움증권 계좌가 있어야 합니다 (없으면 먼저 계좌를 개설합니다)',
      'openapi.kiwoom.com에서 API 사용신청 → 로그인 → 약관 동의 후 신청합니다',
      '계좌 App Key 관리에서 사용할 IP를 등록하고(필수) 계좌를 등록합니다',
      'App Key와 App Secret을 내려받습니다 (한 번만 받을 수 있습니다)',
      '받은 두 파일 안의 값을 아래에 붙여넣습니다',
    ],
    en: [
      'You need a Kiwoom Securities account (open one first if you have none)',
      'At openapi.kiwoom.com: API 사용신청 → log in → agree → apply',
      'Under 계좌 App Key 관리, register your IP (required) and your account',
      'Download the App Key and the App Secret (possible only once)',
      'Paste the values inside the two files below',
    ],
  },
};
