import type { DryRunFixture } from '../../../__tests__/dry-run-types';

/**
 * Dry-run sweep inputs for Arcus (see src/__tests__/dry-run-types.ts).
 * Exported with `module.exports`: the sweep loads fixtures with Node's require(), which cannot load ESM `export`
 * syntax from a .ts file in this CommonJS package.
 *
 * Account reads are public GETs on Arcus, but the sweep's throwaway address has no position or order, so the
 * reads a write command needs before its preview are canned below (shapes from the OpenAPI examples).
 */
const GTT = '4102444800000000'; // 2100-01-01, epoch µs

const fixture: DryRunFixture = {
  args: {
    // Without --side the closing side comes from the position (canned: a 0.01 BTC long → sell legs).
    'order tpsl': ['--symbol', 'BTC-USD', '--tp', '150000', '--sl', '20000'],
    // The generator's `[]` / nonexistent --file are (correctly) rejected; give real JSON rows.
    'order batch': [
      '--orders',
      JSON.stringify([
        { market: 'BTC-USD', side: 'buy', type: 'limit', quantity: '0.001', price: '40000', timeInForce: 'ALO', clientId: 'sweep-a' },
        { market: 'BTC-USD', side: 'sell', type: 'limit', quantity: '0.001', price: '90000', timeInForce: 'ALO', clientId: 'sweep-b' },
      ]),
    ],
    // Cancel by client id needs the market (it is part of the signed payload).
    'order cancel': ['--client-id', 'sweep-a', '--symbol', 'BTC-USD'],
    'order batch-cancel': ['--symbol', 'BTC-USD', '--order-ids', '12345,12346', '--client-ids', 'sweep-a'],
    // Missing echo fields are read from GET /v1/order/12345 (canned).
    'order modify': ['12345', '--price', '41000'],
    // Complete rows need no read.
    'order batch-modify': [
      '--modifies',
      JSON.stringify([{ orderId: '12345', market: 'BTC-USD', price: '41000', quantity: '0.001', side: 'BUY', timeInForce: 'GTT', reduceOnly: false, goodTilTime: GTT }]),
    ],
    // The deadline must be 5 s – 5 min ahead.
    'order schedule-cancel': ['--in', '60'],
    // Reads the position (canned) to side and size the reduce-only order.
    'position close': ['BTC-USD'],
  },
  responses: [
    {
      // GET /v1/positions?address=…&accountIndex=0&market=BTC-USD — a 0.01 BTC long (GetPositionsResponse).
      match: /\/v1\/positions\?/,
      method: 'GET',
      body: {
        positions: {
          '1': {
            address: '0x1111111111111111111111111111111111111111',
            accountIndex: 0,
            marketId: 1,
            marketDisplayName: 'BTC-USD',
            side: 'LONG',
            size: '0.01',
            averageEntryPrice: '48000',
            leverage: '10',
            marginMode: 'CROSS',
          },
        },
        total: 1,
      },
    },
    {
      // GET /v1/order/12345 — a resting GTT buy (reads report GTT as GTC).
      match: /\/v1\/order\/12345\?/,
      method: 'GET',
      body: {
        orderId: '12345',
        marketId: 1,
        marketDisplayName: 'BTC-USD',
        side: 'BUY',
        type: 'LIMIT',
        status: 'OPEN',
        price: '40000',
        originalSize: '0.001',
        remainingSize: '0.001',
        timeInForce: 'GTC',
        goodTilTime: GTT,
        reduceOnly: false,
      },
    },
  ],
};

module.exports = { fixture };
