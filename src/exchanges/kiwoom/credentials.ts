import type { CredentialSpec } from '../../core/types';

export const KIWOOM_CREDENTIALS: CredentialSpec[] = [
  { key: 'appKey', env: 'KIWOOM_APPKEY', description: 'REST API app key (openapi.kiwoom.com → 앱키 관리)', required: true, secret: true },
  { key: 'secretKey', label: 'App Secret', env: 'KIWOOM_SECRETKEY', description: 'REST API secret key', required: true, secret: true },
  { key: 'env', env: 'KIWOOM_ENV', description: 'real | mock (모의투자: mockapi.kiwoom.com, KRX only, needs a mock app key)', default: 'real' },
  { key: 'pageDelayMs', env: 'KIWOOM_PAGE_DELAY_MS', description: 'pause between continuation pages in ms (rate-limit headroom)', default: '250' },
];
