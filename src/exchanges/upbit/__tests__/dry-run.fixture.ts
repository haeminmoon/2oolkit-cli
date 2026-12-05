import type { DryRunFixture } from '../../../__tests__/dry-run-types';

/**
 * Dry-run sweep fixture for Upbit. No write command reads anything before its preview, so no canned
 * responses are needed; only argv the generator cannot derive on its own.
 * Exported with `module.exports`: the sweep loads fixtures with Node's native require() (type stripping only),
 * which rejects ESM `export` syntax in this CommonJS package; `import type` is erased.
 */
const UUID = '9ca023a5-851b-4fec-9f0a-48cd83c2eaae';

const fixture: DryRunFixture = {
  args: {
    // The generator adds both --qty and --remain-only (mutually exclusive); the new limit order reuses the remaining volume.
    'order replace': ['--uuid', UUID, '-t', 'limit', '--remain-only', '-p', '100000000'],
    // --collaterals takes CUR:AMOUNT pairs, which no generated value matches.
    'lending borrow': ['-c', 'BTC', '--amount', '0.01', '--collaterals', 'KRW:1500000,ETH:0.2', '--client-id', 'sweep_borrow_1'],
    'lending add-collateral': [UUID, '--collaterals', 'KRW:500000'],
  },
};

module.exports = { fixture };
