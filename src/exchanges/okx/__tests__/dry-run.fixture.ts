import type { DryRunFixture } from '../../../__tests__/dry-run-types';

/**
 * OKX dry-run sweep fixture: realistic argv for write commands whose inputs the generator cannot guess
 * (JSON legs, ranges, distinct accounts, instIdCode …). Every listed command must still stop at its preview.
 * No skips and no canned private reads: no OKX write command reads private data before its preview.
 */
const LEG = JSON.stringify([{ instId: 'BTC-USDT-SWAP', sz: '25', side: 'buy', tdMode: 'cross' }]);
const QUOTE_LEG = JSON.stringify([{ instId: 'BTC-USDT-SWAP', sz: '25', px: '90000', side: 'buy' }]);

export const fixture: DryRunFixture = {
  args: {
    // spot limit order: px required for limit types
    'order place': ['--symbol', 'BTC-USDT', '--side', 'buy', '--type', 'limit', '--qty', '0.001', '--price', '50000', '--client-id', 'sweep1'],
    // funding → trading (type 0 needs two different accounts)
    'wallet transfer': ['--ccy', 'USDT', '--amt', '10', '--from', 'funding', '--to', 'trading'],
    'subaccount transfer': ['--ccy', 'USDT', '--amt', '10', '--from', 'funding', '--to', 'trading', '--from-sub-account', 'subA', '--to-sub-account', 'subB'],
    'raw': ['POST', '/api/v5/trade/cancel-order', '--params', '{"instId":"BTC-USDT","ordId":"12345"}', '--private'],
    'account move-positions': [
      '--from-acct', '0', '--to-acct', 'subA', '--client-id', 'move1',
      '--legs', JSON.stringify([{ from: { posId: '2065471111340792832', sz: '1', side: 'sell' }, to: { posSide: 'net' } }]),
    ],
    'grid place': ['--symbol', 'BTC-USDT', '--type', 'grid', '--max-px', '100000', '--min-px', '80000', '--grid-num', '10', '--quote-sz', '100'],
    'grid amend': ['12345', '--symbol', 'BTC-USDT', '--tp-trigger-price', '110000'],
    'recurring place': [
      '--stgy-name', 'sweep', '--recurring-list', 'BTC:0.6,ETH:0.4', '--period', 'daily', '--recurring-time', '9', '--time-zone', '8',
      '--amt', '10', '--investment-ccy', 'USDT', '--td-mode', 'cash',
    ],
    'rfq create': ['--counterparties', 'DSK2,DSK3', '--legs', LEG],
    'rfq quote': ['123456', '--quote-side', 'sell', '--legs', QUOTE_LEG],
    'rfq set-quote-products': ['--settings', JSON.stringify([{ instType: 'SWAP', data: [{ instFamily: 'BTC-USDT', maxBlockSz: '10000', makerPxBand: '5' }] }])],
    'rfq cancel-all-after': ['60'],
    'spread cancel-all-after': ['60'],
    'convert repay': ['--debt-ccy', 'ETH,BTC', '--repay-ccy', 'USDT'],
    'ws-trade': ['order', '--args', JSON.stringify({ instIdCode: 10459, tdMode: 'cash', side: 'buy', ordType: 'limit', sz: '0.001', px: '50000' })],
  },
};
