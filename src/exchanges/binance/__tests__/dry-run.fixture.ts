import type { DryRunFixture } from '../../../__tests__/dry-run-types';

/**
 * Dry-run sweep fixture for binance (`SWEEP_ONLY=binance LIVE=1 npx vitest run src/__tests__/dry-run-sweep.test.ts`).
 * Entries are grouped by product; keep each group under its comment header.
 */
export const fixture: DryRunFixture = {
  args: {
    // ── spot / futures / coinm / wallet / subaccount / wsapi (existing clients) ──
    'futures order batch': ['--orders', '[{"symbol":"BTCUSDT","side":"BUY","type":"LIMIT","quantity":"0.01","price":"50000","timeInForce":"GTC"}]'],
    'futures order modify-batch': ['--orders', '[{"symbol":"BTCUSDT","side":"BUY","orderId":12345,"quantity":"0.01","price":"50100"}]'],
    'futures order cancel-batch': ['-s', 'BTCUSDT', '--order-ids', '12345,12346'],
    'coinm order batch': ['--orders', '[{"symbol":"BTCUSD_PERP","side":"BUY","type":"LIMIT","quantity":"1","price":"50000","timeInForce":"GTC"}]'],
    'coinm order modify-batch': ['--orders', '[{"symbol":"BTCUSD_PERP","side":"BUY","orderId":12345,"quantity":"1","price":"50100"}]'],
    'coinm order cancel-batch': ['-s', 'BTCUSD_PERP', '--order-ids', '12345,12346'],
    'subaccount move-position': ['--from-email', 'a@example.com', '--to-email', 'b@example.com', '--positions', '[{"symbol":"BTCUSDT","quantity":"0.001","positionSide":"BOTH"}]'],
    'wallet travel-rule broker-deposit-questionnaire': ['--sub-account-id', 'u1', '--deposit-id', '1', '--questionnaire', '{"isAddressOwner":1}', '--beneficiary-pii', '{"firstName":"A","lastName":"B"}'],
    'wsapi call': ['spot', 'order.place', '--params', '{"symbol":"BTCUSDT","side":"BUY","type":"LIMIT","timeInForce":"GTC","quantity":"0.001","price":"50000"}'],

    // ── margin (commands/margin.ts) ──
    'margin orderlist oto': [
      '-s', 'BTCUSDT', '--working-type', 'limit', '--working-side', 'buy', '--working-price', '50000', '--working-qty', '0.01',
      '--working-iceberg-qty', '0', '--working-tif', 'gtc', '--pending-type', 'limit', '--pending-side', 'sell', '--pending-qty', '0.01',
      '--pending-price', '60000', '--pending-tif', 'gtc',
    ],
    'margin orderlist otoco': [
      '-s', 'BTCUSDT', '--working-type', 'limit', '--working-side', 'buy', '--working-price', '50000', '--working-qty', '0.01', '--working-tif', 'gtc',
      '--pending-side', 'sell', '--pending-qty', '0.01', '--pending-above-type', 'limit-maker', '--pending-above-price', '60000',
      '--pending-below-type', 'stop-loss-limit', '--pending-below-price', '44000', '--pending-below-trigger-price', '45000', '--pending-below-tif', 'gtc',
    ],
    'margin special-key delete': ['--api-name', 'sweep'],

    // ── options (commands/options.ts) ──
    'options block create': ['--liquidity', 'maker', '--legs', '[{"symbol":"BTC-261225-85000-C","side":"BUY","type":"LIMIT","quantity":"1","price":"20"}]'],
    'options order batch-create': ['--orders', '[{"symbol":"BTC-261225-85000-C","side":"BUY","type":"LIMIT","quantity":"0.1","price":"5","timeInForce":"GTC"}]'],
    'options raw': ['POST', '/eapi/v1/order', '--params', '{"symbol":"BTC-261225-85000-C","side":"BUY","type":"LIMIT","quantity":"0.1","price":"5","timeInForce":"GTC"}', '--private'],

    // ── portfolio margin (commands/pm.ts) ──
    'pm cm conditional-create': ['-s', 'BTCUSD_PERP', '--side', 'sell', '--strategy-type', 'stop', '-q', '1', '-p', '59000', '--trigger-price', '60000'],
    'pm raw': ['POST', '/papi/v1/um/order', '--params', '{"symbol":"BTCUSDT","side":"BUY","type":"MARKET","quantity":"0.001"}', '--private'],
  },
};
