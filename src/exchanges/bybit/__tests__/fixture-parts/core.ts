import type { DryRunFixture } from '../../../../__tests__/dry-run-types';

const order = (o: Record<string, unknown>) => JSON.stringify([o]);

/** Dry-run sweep entries for the core commands (market/order/position/account/wallet/…). */
export const coreFixture: DryRunFixture = {
  args: {
    'order batch-create': ['--orders', order({ symbol: 'BTCUSDT', side: 'Buy', orderType: 'Limit', qty: '0.001', price: '10000', timeInForce: 'PostOnly' })],
    'order batch-amend': ['--orders', order({ symbol: 'BTCUSDT', orderId: '1f5a2a1e-0000-4000-8000-000000000001', price: '10001' })],
    'order batch-cancel': ['--orders', order({ symbol: 'BTCUSDT', orderLinkId: 'sweep-1' })],
    'position move': [
      '--from-uid',
      '100001',
      '--to-uid',
      '100002',
      '--legs',
      order({ category: 'linear', symbol: 'BTCUSDT', price: '50000', side: 'Sell', qty: '0.01' }),
    ],
    'account demo-funds': ['--funds', 'USDT:1000,BTC:0.1'],
    'order ws-batch-create': ['--orders', order({ symbol: 'BTCUSDT', side: 'Buy', orderType: 'Limit', qty: '0.001', price: '10000', timeInForce: 'PostOnly' })],
    'order ws-batch-amend': ['--orders', order({ symbol: 'BTCUSDT', orderLinkId: 'sweep-1', price: '10001' })],
    'order ws-batch-cancel': ['--orders', order({ symbol: 'BTCUSDT', orderLinkId: 'sweep-1' })],
    'strategy create': ['--category', 'UTA_USDT', '-s', 'BTCUSDT', '--side', 'buy', '-t', 'twap', '--size', '0.01', '--duration', '600', '--interval', '30'],
    'rate-limit set': ['--uids', '100001,100002', '--biz-type', 'DERIVATIVES', '--rate', '50'],
  },
};
