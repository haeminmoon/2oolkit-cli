import type { DryRunFixture } from '../../../__tests__/dry-run-types';

const EVM = '0x' + '1'.repeat(40);
const inAnHour = String(Date.now() + 3_600_000);
const inTwoHours = String(Date.now() + 7_200_000);

/** Public account snapshot with an open ETH long, for `position close` (and `position margin-mode` without --leverage). */
const ACCOUNT_WITH_POSITION = {
  code: 200,
  total: 1,
  accounts: [
    {
      code: 0,
      account_type: 0,
      index: 1,
      account_index: 1,
      l1_address: EVM,
      available_balance: '1000.000000',
      collateral: '1000.000000',
      status: 1,
      positions: [
        {
          market_id: 0,
          symbol: 'ETH',
          initial_margin_fraction: '20.00',
          sign: 1,
          position: '0.5000',
          avg_entry_price: '3000.00',
          margin_mode: 0,
          allocated_margin: '0.000000',
        },
      ],
      assets: [],
    },
  ],
};

export const fixture: DryRunFixture = {
  args: {
    // the generator picks --file; a batch is normally passed inline
    'order batch': [
      '--orders',
      JSON.stringify([
        { op: 'create', symbol: 'ETH', side: 'buy', type: 'limit', qty: '0.01', price: '1000', tif: 'post-only' },
        { op: 'modify', symbol: 'ETH', id: '12345', qty: '0.02', price: '1001' },
        { op: 'cancel', symbol: 'ETH', id: '12345' },
      ]),
    ],
    // index 4 = the configured key: its public key is derived locally (no private apikeys read)
    'apikey restrict': ['--index', '4', '--markets', 'ETH,BTC', '--ips', '203.0.113.7', '--valid-for', '30d'],
    // maker-only keys must be 4-254 (0-3 are the Lighter apps)
    'apikey set-maker-only': ['4,5'],
    'bo create-market': [
      '--slot', '1500', '--start', inAnHour, '--end', inTwoHours, '--settlement-cap', '100', '--default-price', '50',
      '--symbol', 'BTC-UPDOWN-1H-TEST', '--size-decimals', '4', '--price-decimals', '2', '--taker-fee', '500', '--maker-fee', '0',
      '--min-base', '50000', '--min-quote', '1', '--order-quote-limit', '1000000000', '--oi-limit', '100000000000',
    ],
    'bo update-market': [
      '--slot', '1500', '--market-id', '14945', '--start', inAnHour, '--end', inTwoHours, '--taker-fee', '500', '--maker-fee', '0',
      '--min-base', '50000', '--min-quote', '1', '--order-quote-limit', '1000000000', '--oi-limit', '100000000000', '--frozen',
    ],
    'bo settle-market': ['--slot', '1500', '--market-id', '14945', '--price', '100'],
    'bo event-create': ['--title', 'BTC Up or Down', '--start', inAnHour, '--end', inTwoHours, '--tag', 'btc-updown-1h', '--kind', 'recurrent', '--recurrence', '3600'],
    'bo event-update': ['10957', '--title', 'BTC Up or Down', '--start', inAnHour, '--end', inTwoHours, '--metadata', '{"duration":"1h"}'],
    'bo event-register': ['10957', '--market-id', '14945'],
    'pool stake': ['281474976710000', '--shares', '1000'],
    'pool unstake': ['281474976710000', '--shares', '1000'],
  },
  responses: [
    // GET /api/v1/account?by=index&value=1 — public read the close preview needs (an open ETH long)
    { match: /\/api\/v1\/account\?/, method: 'GET', body: ACCOUNT_WITH_POSITION },
  ],
};
