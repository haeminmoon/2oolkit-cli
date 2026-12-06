import type { CredentialSpec } from '../../core/types';
import { TOSS_BASE_URL } from './constants';

export const TOSS_CREDENTIALS: CredentialSpec[] = [
  {
    key: 'clientId',
    env: 'TOSS_CLIENT_ID',
    description: 'OAuth2 client_id (WTS → 설정 → Open API); every Toss call needs a token',
    required: true,
    secret: true,
  },
  { key: 'clientSecret', env: 'TOSS_CLIENT_SECRET', description: 'OAuth2 client_secret', required: true, secret: true },
  {
    key: 'accountSeq',
    env: 'TOSS_ACCOUNT_SEQ',
    description: 'default accountSeq for account/order commands (default: first BROKERAGE account from `toss account list`)',
  },
  { key: 'baseUrl', env: 'TOSS_API_BASE_URL', description: 'REST base URL override', default: TOSS_BASE_URL, endpoint: { hosts: ['tossinvest.com'] } },
];
