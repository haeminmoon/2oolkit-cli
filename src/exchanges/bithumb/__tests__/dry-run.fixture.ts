import type { DryRunFixture } from '../../../__tests__/dry-run-types';

/**
 * Dry-run sweep fixture for Bithumb. Every write command builds its payload from flags alone (no private read
 * before confirmWrite), so only the batch command needs hand-written argv: the generator's `[]` is rejected.
 * Exported with `module.exports`: the sweep loads fixtures with Node's require() (type stripping only), which
 * rejects ESM `export` syntax in this CommonJS package; `import type` is erased.
 */
const fixture: DryRunFixture = {
  args: {
    'order create-batch': [
      '--orders',
      JSON.stringify([
        { market: 'KRW-BTC', side: 'bid', order_type: 'limit', price: '50000000', volume: '0.0001', client_order_id: 'sweep-1' },
        { market: 'KRW-BTC', side: 'ask', order_type: 'market', volume: '0.0001' },
        { market: 'KRW-ETH', side: 'bid', order_type: 'best', price: '10000', time_in_force: 'ioc' },
      ]),
    ],
  },
};

module.exports = { fixture };
