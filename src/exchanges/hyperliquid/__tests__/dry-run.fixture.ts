import type { DryRunFixture } from '../../../__tests__/dry-run-types';

/*
 * CommonJS export on purpose: the sweep loads fixtures with Node's native require() (type stripping only), which
 * rejects ESM `export` in this CommonJS package; `import type` and member modifiers are erased.
 */

/**
 * Every Hyperliquid read is `POST /info` with the request type in the body, and the sweep matches canned replies on the
 * URL only. `InfoCallMatcher` narrows a canned reply to the /info requests issued by one HyperliquidClient method: the
 * sweep calls `match.test(url)` synchronously inside fetch, so that method is still on the call stack. Everything else
 * (meta, allMids, spotMeta, …) still goes to the real public API under LIVE=1.
 */
class InfoCallMatcher extends RegExp {
  private readonly frame: RegExp;
  constructor(method: string) {
    super('api\\.hyperliquid(-testnet)?\\.xyz/info$');
    this.frame = new RegExp(`\\bHyperliquidClient\\.${method}\\b`);
  }
  override test(url: string): boolean {
    if (!super.test(url)) return false;
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 60;
    const stack = new Error().stack ?? '';
    Error.stackTraceLimit = limit;
    return this.frame.test(stack);
  }
}

/** A 0.01 BTC long (needed by `position close` / `position tpsl` to size and side the reduce-only orders). */
const CLEARINGHOUSE_STATE = {
  assetPositions: [
    {
      type: 'oneWay',
      position: {
        coin: 'BTC',
        szi: '0.01',
        entryPx: '90000.0',
        leverage: { type: 'cross', value: 10 },
        positionValue: '900.0',
        unrealizedPnl: '0.0',
        returnOnEquity: '0.0',
        liquidationPx: null,
        marginUsed: '90.0',
        maxLeverage: 40,
        cumFunding: { allTime: '0.0', sinceOpen: '0.0', sinceChange: '0.0' },
      },
    },
  ],
  marginSummary: { accountValue: '1000.0', totalNtlPos: '900.0', totalRawUsd: '100.0', totalMarginUsed: '90.0' },
  crossMarginSummary: { accountValue: '1000.0', totalNtlPos: '900.0', totalRawUsd: '100.0', totalMarginUsed: '90.0' },
  crossMaintenanceMarginUsed: '30.0',
  withdrawable: '910.0',
  time: 1764900000000,
};

/** One resting BTC bid (needed by `order cancel-all` to build its cancel list). */
const FRONTEND_OPEN_ORDERS = [
  {
    coin: 'BTC',
    side: 'B',
    limitPx: '50000.0',
    sz: '0.001',
    oid: 123456789,
    timestamp: 1764900000000,
    origSz: '0.001',
    triggerCondition: 'N/A',
    isTrigger: false,
    triggerPx: '0.0',
    children: [],
    isPositionTpsl: false,
    reduceOnly: false,
    orderType: 'Limit',
    tif: 'Gtc',
    cloid: null,
  },
];

const fixture: DryRunFixture = {
  args: {
    'order batch': [
      '--orders',
      '[{"symbol":"BTC","side":"buy","qty":"0.001","type":"limit","price":"50000","tif":"alo"},{"symbol":"ETH","side":"sell","qty":"0.01","type":"limit","price":"9000","tif":"alo"}]',
    ],
    'order batch-modify': ['--modifies', '[{"oid":123456789,"symbol":"BTC","side":"buy","qty":"0.001","price":"50000","tif":"alo"}]'],
    'order cancel-all': [],
    'position close': ['-s', 'BTC'],
    'position tpsl': ['-s', 'BTC', '--tp', '200000', '--sl', '50000'],
    'vault backstop-transfer': ['--dex', 'xyz', '--amount', '1000', '--direction', 'deposit'],
    'account priority-bid': ['--slot', '0', '--ip', '1.2.3.4', '--max-gas', '10000000'],
    'wallet send-to-evm-with-data': ['--token', 'PURR', '--amount', '1', '--recipient', '0x' + '11'.repeat(20), '--chain-id', '999', '--gas-limit', '200000', '--data', '0xdeadbeef'],
    raw: ['POST', '/exchange', '--params', '{"type":"noop"}', '--private'],
  },
  responses: [
    { match: new InfoCallMatcher('clearinghouseState'), method: 'POST', body: CLEARINGHOUSE_STATE },
    { match: new InfoCallMatcher('frontendOpenOrders'), method: 'POST', body: FRONTEND_OPEN_ORDERS },
  ],
};

module.exports = { fixture };
