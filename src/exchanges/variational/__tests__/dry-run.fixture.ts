import type { DryRunFixture } from '../../../__tests__/dry-run-types';

/**
 * Every Variational write builds its request from flags alone (no private read before the preview), so the
 * fixture only pins realistic argv. The Omni API has exactly three state-changing routes (trade scope):
 * POST /v1/orders, DELETE /v1/orders, DELETE /v1/orders/batch — plus `raw` for non-GET.
 *
 * Exported with `module.exports`: the sweep loads fixtures with Node's native require() (type stripping only), which
 * rejects ESM `export` syntax in this CommonJS package; `import type` is erased.
 */
const fixture: DryRunFixture = {
  args: {
    'order create': [
      '-s', 'BTC-PERP', '--side', 'buy', '-t', 'limit', '-q', '0.001', '-p', '40000', '--trigger-by', 'quote',
      '--max-slippage', '0.01', '--client-id', 'sweep:0001', '--tp', '60000', '--sl', '35000', '--sl-size', 'position',
    ],
    'order cancel': ['--client-id', 'sweep:0001'],
    'order cancel-all': ['-s', 'BTC-PERP'],
    raw: ['DELETE', '/v1/orders/batch', '--params', '{"all":true}', '--private'],
  },
};

module.exports = { fixture };
