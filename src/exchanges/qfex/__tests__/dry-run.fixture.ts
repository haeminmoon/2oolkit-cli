import type { DryRunFixture } from '../../../__tests__/dry-run-types';

/**
 * Dry-run sweep inputs for QFEX (see src/__tests__/dry-run-types.ts). CommonJS export on purpose: the sweep loads
 * fixtures with Node's native require() (type stripping only), which rejects ESM `export`; `import type` is erased.
 */

const PRIMARY = '6f9619ff-8b86-d011-b42d-00c04fc964ff';
const SUB = '11111111-1111-4111-8111-111111111111';
const SIWE =
  'www.qfex.com wants you to sign in with your Ethereum account:\n0x0000000000000000000000000000000000000001\n\n' +
  'Authorize QFEX to create a trading API key for builder cb07663a-bcf5-49c5-acc2-96f5d5b062de on my main account.\n\n' +
  'URI: https://www.qfex.com\nVersion: 1\nChain ID: 1\nNonce: 27c41a80ab6a61cf914075b1caffe3d8\nIssued At: 2026-12-04T12:00:00Z';

const fixture: DryRunFixture = {
  args: {
    // the generator's "1" is outside the documented 5000-10000 / 0-5000 bps bounds
    'account builder-code-create': ['--qfex-bps', '5000', '--builder-bps', '3000'],
    // "main" exercises the primary-account lookup (canned GET /user/subaccounts/balance below)
    'wallet transfer': ['--from', 'main', '--to', SUB, '--amount', '25'],
    'subaccount transfer': ['--from', SUB, '--to', PRIMARY, '--amount', '25.5'],
    // fields not given as flags become <from live order> placeholders; no WebSocket is opened for the preview
    'order modify': ['--symbol', 'AAPL-USD', '--order-id', PRIMARY, '--price', '201.5'],
    'builder wallet-key-create': ['--message', SIWE, '--signature', '0x' + 'ab'.repeat(65)],
    'wallet bank-account-add': [
      '--first-name', 'Jane', '--last-name', 'Doe', '--routing-number', '123456789', '--bank-name', 'Example Bank',
      '--account-number', '000123456789', '--street', '100 Main Street', '--country', 'USA', '--state', 'NY',
      '--city', 'New York', '--postal-code', '10001',
    ],
    'wallet fiat-withdraw': ['--amount', '100', '--bank-account', PRIMARY, '--rail', 'wire'],
    'raw-ws': ['add_order', '--params', '{"symbol":"AAPL-USD","side":"BUY","order_type":"LIMIT","order_time_in_force":"GTC","quantity":1,"price":200}'],
  },
  responses: [
    {
      match: /api\.qfex\.com\/user\/subaccounts\/balance/,
      method: 'GET',
      body: {
        accounts: [
          { account_id: PRIMARY, available_balance: 100, equity: 100, is_master: true },
          { account_id: SUB, available_balance: 0, equity: 0, is_master: false },
        ],
      },
    },
  ],
};

module.exports = { fixture };
