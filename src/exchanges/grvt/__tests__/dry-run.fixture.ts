import type { DryRunFixture } from '../../../__tests__/dry-run-types';

/**
 * Dry-run sweep fixture for GRVT. Limit orders use realistic BTC_USDT_Perp values (tick 0.1, min size 0.001,
 * min notional 100) because the CLI runs the documented pre-send order checks against live instrument data
 * (public market-data reads) before printing the preview.
 */
const SUB = '1234567890';
const ADDR = '0x' + '1'.repeat(40);

export const fixture: DryRunFixture = {
  args: {
    'order create': ['-s', 'BTC_USDT_Perp', '--side', 'buy', '-q', '0.01', '-p', '60000', '--tif', 'gtt', '--post-only', '--sub-account', SUB],
    'order replace': ['-s', 'BTC_USDT_Perp', '--side', 'buy', '-q', '0.01', '-p', '59000.5', '--order-id', '0x01', '--sub-account', SUB],
    'order batch': [
      '--sub-account',
      SUB,
      '--orders',
      JSON.stringify([
        { symbol: 'BTC_USDT_Perp', side: 'buy', qty: '0.01', price: '58000' },
        { symbol: 'BTC_USDT_Perp', side: 'buy', qty: '0.02', price: '57000', tif: 'gtt', postOnly: true },
      ]),
    ],
    'order bracket': ['-s', 'BTC_USDT_Perp', '--side', 'buy', '-q', '0.01', '-p', '60000', '--tp', '66000', '--sl', '55000', '--sl-limit', '54900', '--sub-account', SUB],
    'order tpsl': ['-s', 'BTC_USDT_Perp', '--side', 'sell', '-q', '0.01', '--tp', '66000', '--sl', '55000', '--sub-account', SUB],
    'algo chase': ['-s', 'BTC_USDT_Perp', '--side', 'buy', '-q', '0.01', '--max-distance', '50', '--sub-account', SUB],
    'wallet bridge-withdraw': ['--to', ADDR, '--chain', 'BASE', '--amount', '100', '--token-in', 'USDT'],
    'vault invest': ['--vault-id', '4211543862', '--amount', '100', '--currency', 'USDT', '--to-currency', 'USDC', '--rate', '0.9998'],
    'account authorize-builder': ['--builder', '0x' + '2'.repeat(40), '--max-futures-fee', '0.1', '--max-spot-fee', '0.05', '--main-account', ADDR],
  },
  responses: [
    // Edge GET (session cookie): bridge routes + partner account, read before the bridge-withdraw preview.
    {
      match: /edge\.grvt\.io\/api\/v1\/bridge\/withdrawal-info$/,
      method: 'GET',
      body: { provider: 'RHINO', funding_address: '0x' + '9'.repeat(40), route: { USDT: [{ chain: 'BASE', chain_id: '8453', chain_type: 'evm', tokens_out: ['USDT'] }] } },
    },
    // Edge POST quote (see readPost): the preview shows the real pay/receive amounts and fee.
    {
      match: /edge\.grvt\.io\/api\/v1\/bridge\/withdrawal-quote$/,
      method: 'POST',
      body: { quote_id: 'sweep-quote', pay_amount: '100', receive_amount: '99.5', fee: '0.5', fee_usd: '0.5', speed: 'fast', expires_at: '2099-01-01T00:00:00Z' },
    },
  ],
  readPost: [
    // withdrawal-quote only prices a withdrawal: docs (Deposits and withdrawals, step 2) "Get a quote. Nothing moves yet."
    /edge\.grvt\.io\/api\/v1\/bridge\/withdrawal-quote$/,
  ],
};
