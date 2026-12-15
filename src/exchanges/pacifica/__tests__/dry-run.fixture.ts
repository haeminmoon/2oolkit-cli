/**
 * Dry-run sweep inputs for Pacifica (see src/__tests__/dry-run-types.ts).
 * CommonJS on purpose: the sweep loads fixtures with Node's native require() (type stripping only), which
 * rejects ESM `import`/`export`; `import type` is erased.
 */
import type { DryRunFixture } from '../../../__tests__/dry-run-types';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const bs58 = require('bs58').default as { encode(b: Uint8Array): string };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const nacl = require('tweetnacl') as { sign: { keyPair: { fromSeed(seed: Uint8Array): { secretKey: Uint8Array } } } };

/** Throwaway subaccount key derived from a fixed seed (never a real wallet). */
const SUB_KEY = bs58.encode(nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(13)).secretKey);

/** `GET /positions` reply for the commands that look up the open position before their preview. */
const POSITIONS = {
  success: true,
  data: [
    {
      id: '0f8e7c2a-1111-4222-8333-944445555666',
      symbol: 'BTC',
      side: 'bid',
      amount: '0.01',
      entry_price: '90000',
      margin: '0',
      funding: '0',
      isolated: false,
      liquidation_price: null,
      realized_pnl: '0',
      created_at: 1764900000000,
      updated_at: 1764900000000,
      li: 1,
    },
  ],
  error: null,
  code: null,
  last_order_id: 1,
};

const fixture: DryRunFixture = {
  // `wallet faucet` exists on the testnet program only; nothing else in the sweep reads the network before
  // its preview except the canned `/positions` below, so the whole run uses the testnet profile.
  profile: { env: { PACIFICA_ENV: 'testnet' } },
  args: {
    'account auto-lend': ['disabled'],
    // a code and a ceiling of the account's own: nothing is approved, or revoked, on a default
    'account builder-approve': ['--code', 'MYCODE', '--max-fee-rate', '0.0001'],
    'account builder-revoke': ['--code', 'MYCODE'],
    'order batch': [
      '--actions',
      JSON.stringify([
        { type: 'Create', data: { symbol: 'BTC', price: '50000', amount: '0.001', side: 'bid', tif: 'ALO', reduce_only: false } },
        { type: 'Cancel', data: { symbol: 'BTC', order_id: 12345 } },
      ]),
    ],
    'position close': ['--symbol', 'BTC', '--qty', '0.005'],
    'position tpsl': ['--symbol', 'BTC', '--tp', '150000', '--sl', '60000'],
    'print create': ['--game', 'BTC_24H', '--amount', '100', '--direction', 'short', '--strike', '150000', '--leverage', '2', '--segments', '7'],
    'subaccount create': ['--sub-private-key', SUB_KEY],
    'wallet faucet': ['--amount', '1000'],
  },
  responses: [{ match: /\/api\/v1\/positions\?account=/, method: 'GET', body: POSITIONS }],
};

module.exports = { fixture };
