import type { CredentialSpec } from '../../core/types';

export const OKX_CREDENTIALS: CredentialSpec[] = [
  { key: 'apiKey', env: 'OKX_API_KEY', description: 'API key', required: true },
  { key: 'secretKey', env: 'OKX_SECRET_KEY', description: 'API secret key', required: true, secret: true },
  { key: 'passphrase', env: 'OKX_PASSPHRASE', description: 'API key passphrase', required: true, secret: true },
  {
    key: 'env',
    env: 'OKX_ENV',
    description: 'live | demo (demo trading: x-simulated-trading header + wspap WebSocket; needs a demo API key). OKX_DEMO=true also selects demo',
    default: 'live',
  },
  {
    key: 'baseUrl',
    env: 'OKX_BASE_URL',
    description: 'REST host override, e.g. https://us.okx.com or https://eea.okx.com for regional accounts (default https://openapi.okx.com)',
    endpoint: { hosts: ['okx.com'] },
  },
  {
    key: 'wsBaseUrl',
    env: 'OKX_WS_BASE_URL',
    description: 'WebSocket host override, e.g. wss://wseea.okx.com (/ws/v5/<public|private|business> is appended)',
    endpoint: { hosts: ['okx.com'] },
  },
];
