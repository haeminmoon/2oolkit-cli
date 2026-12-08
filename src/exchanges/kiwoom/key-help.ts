import type { KeyHelp } from '../../core/types';

/** How a person gets the key of this exchange: its own pages, and what to do there. Shown on the key registration page. */
export const KEY_HELP: KeyHelp = {
  signup: { url: 'https://www.kiwoom.com/h/customer/acctopen/VAcctOpenInfoView' },
  manage: 'https://openapi.kiwoom.com/mgmt/VOpenApiRegView',
  guide: 'https://openapi.kiwoom.com/intro/serviceInfo',
  steps: [
    'You need a Kiwoom Securities account (open one first if you have none)',
    'At openapi.kiwoom.com: API 사용신청 → log in → agree → apply',
    'Under 계좌 App Key 관리, register your IP (required) and your account',
    'Download the App Key and the App Secret (possible only once)',
    'Paste the values inside the two files below',
  ],
};
