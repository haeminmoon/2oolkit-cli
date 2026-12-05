import type { DryRunFixture } from '../../../__tests__/dry-run-types';

/**
 * Dry-run sweep fixture for Toss. Every write command builds its body locally and previews it without any network
 * call (the account header preview comes from TOSS_ACCOUNT_SEQ), so no canned responses or skips are needed.
 * Exported with `module.exports`: the sweep loads fixtures with Node's native require() (type stripping only), which
 * rejects ESM `export` syntax in this CommonJS package; `import type` is erased.
 */
const fixture: DryRunFixture = {
  args: {
    // The generator adds both --qty and --amount after "pass exactly one of --qty or --amount"; give a KR limit buy.
    'order create': ['--symbol', '005930', '--side', 'buy', '--type', 'limit', '--qty', '1', '--price', '70000'],
    // KR modify: --symbol enables the local KR rules (integer quantity required).
    'order modify': ['ORD-1', '--type', 'limit', '--price', '71000', '--qty', '1', '--symbol', '005930'],
    // OCO: two SELL legs, first trigger > current price > second trigger, LIMIT only.
    'conditional create': [
      '--symbol', '005930', '--kind', 'oco', '--type', 'limit', '--qty', '1', '--expire', '2027-06-30',
      '--trigger-price', '80000', '--price', '80000', '--second-trigger-price', '68000', '--second-price', '67000',
    ],
    'conditional modify': [
      'gaZIG-dYMWil8AAXyPmlRg', '--symbol', '005930', '--kind', 'single', '--type', 'market', '--qty', '1',
      '--expire', '2027-06-30', '--side', 'sell', '--trigger-price', '65000',
    ],
  },
};

module.exports = { fixture };
