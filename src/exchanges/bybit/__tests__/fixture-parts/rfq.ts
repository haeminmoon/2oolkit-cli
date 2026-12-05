import type { DryRunFixture } from '../../../../__tests__/dry-run-types';

/** Dry-run sweep entries for the rfq commands. */
export const rfqFixture: DryRunFixture = {
  args: {
    // legs use the CATEGORY:SYMBOL:SIDE:QTY / CATEGORY:SYMBOL:PRICE specs the generator cannot invent
    'rfq create': ['--counterparties', 'SPMAKERTEST', '--leg', 'option:BTC-25JUL25-100000-C:buy:100', '--hedge', 'BTCUSDT:sell:46:121500.0', '--client-id', 'sweepRfq1'],
    'rfq quote': ['--rfq-id', '1756885055799241492396882271696580', '--buy', 'option:BTC-25JUL25-100000-C:1500', '--sell', 'option:BTC-25JUL25-100000-C:1400', '--expire-in', '60'],
  },
};
