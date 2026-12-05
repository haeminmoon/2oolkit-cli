import type { DryRunFixture } from '../../../../__tests__/dry-run-types';

const QUOTE = JSON.stringify({
  fromTokenCode: 'CEX_1',
  fromTokenAmount: '100',
  toTokenCode: 'DEX_123',
  quoteData: 'eyJhbGciOiJIUzI1NiJ9',
  gas: '0.0003',
  quoteMode: 0,
  correctingCode: 'a1b2c3d4e5f6',
});

/** Dry-run sweep entries for the alpha commands. */
export const alphaFixture: DryRunFixture = {
  args: {
    'alpha trade purchase': ['--slippage', '0.01', '--quote', QUOTE],
    'alpha trade redeem': [
      '--slippage',
      '0.01',
      '--from',
      'DEX_123',
      '--amount',
      '12500000',
      '--to',
      'CEX_1',
      '--quote-data',
      'eyJhbGciOiJIUzI1NiJ9',
      '--gas',
      '0.0003',
      '--quote-mode',
      'auto',
      '--correcting-code',
      'a1b2c3d4e5f6',
    ],
    'alpha prediction buy': ['--token-id', 'token_yes_123', '--event-id', 'event_123', '--amount', '100', '--slippage', '0.05'],
    'alpha prediction sell': ['--token-id', 'token_yes_123', '--event-id', 'event_123', '--qty', '10', '--slippage', '0.05'],
  },
};
