import type { DryRunFixture } from '../../../__tests__/dry-run-types';

/**
 * Dry-run sweep inputs for Backpack (see src/__tests__/dry-run-types.ts).
 * Exported with `module.exports`: the sweep loads fixtures with Node's require(), which cannot load ESM `export`
 * syntax from a .ts file in this CommonJS package.
 */
const fixture: DryRunFixture = {
  args: {
    // 1..50 native order objects; the generator's `[]` is (correctly) rejected before the preview.
    'order batch': [
      '--orders',
      JSON.stringify([
        { symbol: 'SOL_USDC', side: 'Bid', orderType: 'Limit', price: '100', quantity: '0.1', postOnly: true, clientId: 1 },
        { symbol: 'SOL_USDC', side: 'Ask', orderType: 'Limit', price: '300', quantity: '0.1', postOnly: true, clientId: 2 },
      ]),
    ],
    // Reads the position (canned below) to size and side the reduce-only order.
    'position close': ['--symbol', 'SOL_USDC_PERP'],
    // The address is the RFC 8032 §7.1 test-1 public key in base58: nobody's account.
    'wallet withdraw': ['--asset', 'USDC', '--blockchain', 'Solana', '--address', 'FVen3X669xLzsi6N2V91DoiyzHzg1uAgqiT8jZ9nS96Z', '-q', '10'],
    'rfq submit': ['--symbol', 'SOL_USDC_RFQ', '--side', 'buy', '-q', '1'],
  },
  responses: [
    {
      // GET /api/v1/position?symbol=SOL_USDC_PERP (FuturePositionWithMargin; a short of 2.5 SOL)
      match: /\/api\/v1\/position\?/,
      method: 'GET',
      body: [
        {
          symbol: 'SOL_USDC_PERP',
          netQuantity: '-2.5',
          netExposureQuantity: '-2.5',
          netExposureNotional: '-375',
          netCost: '-372.5',
          entryPrice: '149',
          breakEvenPrice: '149.1',
          markPrice: '150',
          estLiquidationPrice: '210',
          pnlRealized: '0',
          pnlUnrealized: '-2.5',
          cumulativeFundingPayment: '0',
          cumulativeInterest: '0',
          imf: '0.02',
          mmf: '0.0125',
          positionId: '1',
          userId: 1,
          subaccountId: 0,
        },
      ],
    },
  ],
};

module.exports = { fixture };
