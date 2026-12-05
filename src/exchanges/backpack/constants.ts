/**
 * Backpack Exchange constants. Source: https://docs.backpack.exchange (OpenAPI spec embedded in the docs page,
 * changelog through 2026-12-02).
 */

export const BACKPACK_BASE_URL = 'https://api.backpack.exchange';
export const BACKPACK_WS_URL = 'wss://ws.backpack.exchange';

/** Default `X-Window` (ms). The docs say a request without the header is still signed with `window=5000`. */
export const DEFAULT_WINDOW = 5000;
/** Maximum `X-Window` (ms) per the current docs (was 60000 in 2024). */
export const MAX_WINDOW = 600_000;

/**
 * Signing instruction for every signed REST route, keyed `${METHOD} ${path}`.
 * Every instruction listed in the docs' Authentication section appears here, except the WebSocket-only `subscribe`.
 */
export const INSTRUCTIONS: Record<string, string> = {
  // Account
  'GET /api/v1/account': 'accountQuery',
  'PATCH /api/v1/account': 'accountUpdate',
  'POST /api/v1/account/convertDust': 'convertDust',
  'GET /api/v1/account/limits/borrow': 'maxBorrowQuantity',
  'GET /api/v1/account/limits/order': 'maxOrderQuantity',
  'GET /api/v1/account/limits/withdrawal': 'maxWithdrawalQuantity',
  // Borrow lend
  'GET /api/v1/borrowLend/positions': 'borrowLendPositionQuery',
  'POST /api/v1/borrowLend': 'borrowLendExecute',
  // Capital
  'GET /api/v1/capital': 'balanceQuery',
  'GET /api/v1/capital/collateral': 'collateralQuery',
  'GET /wapi/v1/capital/deposits': 'depositQueryAll',
  'GET /wapi/v1/capital/deposit/address': 'depositAddressQuery',
  'GET /wapi/v1/capital/withdrawals': 'withdrawalQueryAll',
  'POST /wapi/v1/capital/withdrawals': 'withdraw',
  // Orders
  'GET /api/v1/order': 'orderQuery',
  'POST /api/v1/order': 'orderExecute',
  'DELETE /api/v1/order': 'orderCancel',
  'POST /api/v1/orders': 'orderExecute', // batch: one `instruction=orderExecute&…` block per order
  'GET /api/v1/orders': 'orderQueryAll',
  'DELETE /api/v1/orders': 'orderCancelAll',
  // Positions
  'GET /api/v1/position': 'positionQuery',
  // RFQ
  'POST /api/v1/rfq': 'rfqSubmit',
  'POST /api/v1/rfq/quote': 'quoteSubmit',
  'POST /api/v1/rfq/accept': 'quoteAccept',
  'POST /api/v1/rfq/cancel': 'rfqCancel',
  'GET /api/v1/rfqs': 'rfqQuery',
  // History
  'GET /wapi/v1/history/borrowLend': 'borrowHistoryQueryAll',
  'GET /wapi/v1/history/interest': 'interestHistoryQueryAll',
  'GET /wapi/v1/history/borrowLend/positions': 'borrowPositionHistoryQueryAll',
  'GET /wapi/v1/history/dust': 'dustHistoryQueryAll',
  'GET /wapi/v1/history/fills': 'fillHistoryQueryAll',
  'GET /wapi/v1/history/funding': 'fundingHistoryQueryAll',
  'GET /wapi/v1/history/orders': 'orderHistoryQueryAll',
  'GET /wapi/v1/history/rfq': 'rfqHistoryQueryAll',
  'GET /wapi/v1/history/quote': 'quoteHistoryQueryAll',
  'GET /wapi/v1/history/rfq/fill': 'rfqFillHistoryQueryAll',
  'GET /wapi/v1/history/quote/fill': 'quoteFillHistoryQueryAll',
  'GET /wapi/v1/history/settlement': 'settlementHistoryQueryAll',
  'GET /wapi/v1/history/position': 'positionHistoryQueryAll',
};

/** Instruction used to sign private WebSocket subscriptions. */
export const WS_SUBSCRIBE_INSTRUCTION = 'subscribe';

/** Look up the instruction for a route; undefined for public routes. */
export function instructionFor(method: string, path: string): string | undefined {
  return INSTRUCTIONS[`${method.toUpperCase()} ${path.split('?')[0]}`];
}

// ─── Enums (from the OpenAPI components) ─────────────────────────────────

export const MARKET_TYPES = ['SPOT', 'PERP', 'IPERP', 'DATED', 'PREDICTION', 'RFQ'] as const;
export const SIDES = ['Bid', 'Ask'] as const;
export const ORDER_TYPES = ['Market', 'Limit'] as const;
export const TIME_IN_FORCE = ['GTC', 'IOC', 'FOK'] as const;
export const SELF_TRADE_PREVENTION = ['RejectTaker', 'RejectMaker', 'RejectBoth'] as const;
export const TRIGGER_BY = ['MarkPrice', 'LastPrice', 'IndexPrice'] as const;
export const SLIPPAGE_TOLERANCE_TYPES = ['TickSize', 'Percent'] as const;
export const CANCEL_ORDER_TYPES = ['RestingLimitOrder', 'ConditionalOrder'] as const;
export const SORT_DIRECTIONS = ['Asc', 'Desc'] as const;
export const ASSET_CLASSES = ['CRYPTO', 'STOCK'] as const;
export const FILL_TYPES = [
  'User',
  'BookLiquidation',
  'Adl',
  'Backstop',
  'Liquidation',
  'AllLiquidation',
  'CollateralConversion',
  'CollateralConversionAndSpotLiquidation',
] as const;
export const RFQ_FILL_TYPES = ['User', 'CollateralConversion'] as const;
export const ORDER_STATUSES = ['Cancelled', 'Expired', 'Filled', 'New', 'PartiallyFilled', 'TriggerPending', 'TriggerFailed'] as const;
export const RFQ_EXECUTION_MODES = ['AwaitAccept', 'Immediate'] as const;
export const POSITION_STATES = ['Open', 'Closed'] as const;
export const BORROW_LEND_SIDES = ['Borrow', 'Lend'] as const;
export const BORROW_LEND_EVENT_TYPES = ['Borrow', 'BorrowRepay', 'Lend', 'LendRedeem'] as const;
export const BORROW_LEND_SOURCES = [
  'AdlProvider',
  'AutoBorrowRepay',
  'AutoLend',
  'BackstopProvider',
  'DustConversion',
  'Interest',
  'Liquidation',
  'LiquidationAdl',
  'LiquidationBackstop',
  'Manual',
  'Reconciliation',
  'Rfq',
  'SpotMargin',
  'Withdrawal',
] as const;
export const BORROW_LEND_MARKET_HISTORY_INTERVALS = ['1d', '1w', '1month', '1year'] as const;
export const INTEREST_PAYMENT_SOURCES = ['BorrowLend'] as const;
export const SETTLEMENT_SOURCE_FILTERS = ['BackstopLiquidation', 'FundingPayment', 'RealizePnl', 'TradingFees', 'TradingFeesSystem'] as const;
export const DEPTH_LIMITS = ['5', '10', '20', '50', '100', '500', '1000'] as const;
export const TICKER_INTERVALS = ['1d', '1w'] as const;
export const KLINE_PRICE_TYPES = ['Last', 'Index', 'Mark'] as const;
export const DATA_SOURCES = ['Venue', 'External'] as const;
export const BLOCKCHAINS = [
  '0G', 'Aptos', 'Arbitrum', 'Arc', 'Avalanche', 'Base', 'Berachain', 'Bitcoin', 'BitcoinCash', 'Bsc', 'Cardano',
  'Dogecoin', 'Eclipse', 'EqualsMoney', 'Ethereum', 'Fogo', 'HyperEVM', 'Hyperliquid', 'Linea', 'Litecoin', 'Monad',
  'Near', 'Optimism', 'Plasma', 'Polygon', 'Robinhood', 'Sei', 'Sui', 'Solana', 'Stable', 'Story', 'Tempo', 'Tron',
  'XRP', 'Zcash',
] as const;

/** Kline interval → seconds. Keys are the exact strings the API accepts. */
export const KLINE_INTERVAL_SECONDS: Record<string, number> = {
  '1s': 1,
  '1m': 60,
  '3m': 180,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '2h': 7200,
  '4h': 14_400,
  '6h': 21_600,
  '8h': 28_800,
  '12h': 43_200,
  '1d': 86_400,
  '3d': 259_200,
  '1w': 604_800,
  '1month': 2_592_000,
};
export const KLINE_INTERVALS = Object.keys(KLINE_INTERVAL_SECONDS);

/**
 * GET /api/v1/klines rejects windows wider than 2000 bars ("Time range between startTime and endTime is too long").
 * Not in the docs; verified live (boundary inclusive).
 */
export const KLINES_MAX_BARS = 2000;

/** POST /api/v1/orders accepts 1..50 orders. */
export const MAX_BATCH_ORDERS = 50;

/** WebSocket SUBSCRIBE/UNSUBSCRIBE accept at most 1000 stream names per request. */
export const WS_MAX_STREAMS_PER_REQUEST = 1000;

export const DEPTH_STREAM_SPEEDS = ['realtime', '200ms', '600ms', '1000ms'] as const;
