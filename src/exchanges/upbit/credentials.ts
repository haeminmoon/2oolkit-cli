import type { CredentialSpec } from '../../core/types';

export const UPBIT_CREDENTIALS: CredentialSpec[] = [
  { key: 'accessKey', env: 'UPBIT_ACCESS_KEY', description: 'Open API access key', required: true },
  { key: 'secretKey', env: 'UPBIT_SECRET_KEY', description: 'Open API secret key', required: true, secret: true },
  {
    key: 'region',
    env: 'UPBIT_REGION',
    description: 'Exchange region: kr (api.upbit.com) | sg | id | th',
    default: 'kr',
  },
];
