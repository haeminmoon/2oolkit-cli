import type { DryRunFixture } from '../../../__tests__/dry-run-types';

/**
 * Flipster dry-run sweep fixture. No write command reads anything before its preview (the tradable-symbol
 * pre-flight of `order create` / `position open` and the pending-order read of `order cancel-all` only run
 * after --yes), so there are no canned responses and nothing is skipped. The argv below are realistic
 * values from the docs' examples rather than the generator's guesses.
 *
 * Exported with `module.exports`: the sweep loads fixtures with Node's require(), which cannot load ESM
 * `export` syntax from a .ts file in this CommonJS package.
 */
const UUID = '0b5c3f9e-1a2b-4c3d-8e9f-0123456789ab';

const fixture: DryRunFixture = {
  args: {
    'account trade-mode': ['multiple_positions'],
    // Place Order doc example "Limit Order with IOC".
    'order create': ['-s', 'BTCUSDT.PERP', '--side', 'buy', '-t', 'limit', '-p', '95000', '-q', '0.5', '--tif', 'ioc'],
    'order tpsl': ['-s', 'BTCUSDT.PERP', '--order-id', UUID, '--tp', '100000', '--sl', '80000'],
    'order cancel': ['-s', 'BTCUSDT.PERP', '--order-id', UUID],
    'order cancel-all': ['-s', 'BTCUSDT.PERP'],
    'position leverage': ['-s', 'BTCUSDT.PERP', '--leverage', '10', '--margin-type', 'isolated'],
    'position margin': ['-s', 'BTCUSDT.PERP', '--amount', '10', '--action', 'add', '--slot', '1'],
    'position open': ['-s', 'BTCUSDT.PERP', '--side', 'sell', '--leverage', '5', '--amount', '100'],
    'position close': ['-s', 'BTCUSDT.PERP', '--slot', '1', '--side', 'buy'],
    'position resize': ['-s', 'BTCUSDT.PERP', '--slot', '1', '--side', 'sell', '-q', '0.001'],
    raw: ['DELETE', '/api/v1/trade/order', '--params', `{"symbol":"BTCUSDT.PERP","orderId":"${UUID}"}`, '--private'],
  },
};

module.exports = { fixture };
