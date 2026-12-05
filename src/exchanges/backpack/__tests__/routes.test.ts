import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackpackClient } from '../client';
import { verifySignature } from '../signing';

/**
 * Every client method → documented HTTP method, path, instruction and parameters (docs OpenAPI, 65 operations; the
 * session-only `GET /api/v1/borrowLend/position/liquidationPrice` is excluded). For signed routes the signature must
 * verify against `instruction=<doc instruction>&<the exact query / sorted body pairs>&timestamp&window`.
 */
const SEED = 'nWGxne/9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A=';
const PUB = '11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=';
const NOW = 1614550000000;

type Row = [method: string, call: (c: BackpackClient) => Promise<unknown>, http: string, path: string, instruction: string | null, params?: string];

const ROWS: Row[] = [
  // System / assets / markets / futures / trades / stocks / borrow-lend markets (public)
  ['getStatus', (c) => c.getStatus(), 'GET', '/api/v1/status', null],
  ['ping', (c) => c.ping(), 'GET', '/api/v1/ping', null],
  ['getTime', (c) => c.getTime(), 'GET', '/api/v1/time', null],
  ['getWallets', (c) => c.getWallets(), 'GET', '/api/v1/wallets', null],
  ['getAssets', (c) => c.getAssets({ country: 'KR' }), 'GET', '/api/v1/assets', null, 'country=KR'],
  ['getCollateralParameters', (c) => c.getCollateralParameters(), 'GET', '/api/v1/collateral', null],
  ['getMarkets', (c) => c.getMarkets({ marketType: ['SPOT', 'RFQ'] }), 'GET', '/api/v1/markets', null, 'marketType=SPOT&marketType=RFQ'],
  ['getMarket', (c) => c.getMarket('SOL_USDC'), 'GET', '/api/v1/market', null, 'symbol=SOL_USDC'],
  ['getTicker', (c) => c.getTicker({ symbol: 'SOL_USDC', interval: '1w', source: 'Venue' }), 'GET', '/api/v1/ticker', null, 'symbol=SOL_USDC&interval=1w&source=Venue'],
  ['getTickers', (c) => c.getTickers({ interval: '1d' }), 'GET', '/api/v1/tickers', null, 'interval=1d'],
  ['getDepth', (c) => c.getDepth({ symbol: 'SOL_USDC', limit: '20' }), 'GET', '/api/v1/depth', null, 'symbol=SOL_USDC&limit=20'],
  [
    'getKlines',
    (c) => c.getKlines({ symbol: 'AAPL.US_USDC', interval: '1h', startTime: 1, endTime: 2, priceType: 'Last', source: 'External', fill: false }),
    'GET',
    '/api/v1/klines',
    null,
    'symbol=AAPL.US_USDC&interval=1h&startTime=1&endTime=2&priceType=Last&source=External&fill=false',
  ],
  ['getMarkPrices', (c) => c.getMarkPrices({ symbol: 'SOL_USDC_PERP', marketType: 'PERP' }), 'GET', '/api/v1/markPrices', null, 'symbol=SOL_USDC_PERP&marketType=PERP'],
  ['getOpenInterest', (c) => c.getOpenInterest({ symbol: 'SOL_USDC_PERP' }), 'GET', '/api/v1/openInterest', null, 'symbol=SOL_USDC_PERP'],
  ['getFundingIntervalRates', (c) => c.getFundingIntervalRates({ symbol: 'SOL_USDC_PERP', limit: 10, offset: 5 }), 'GET', '/api/v1/fundingRates', null, 'symbol=SOL_USDC_PERP&limit=10&offset=5'],
  ['getRecentTrades', (c) => c.getRecentTrades({ symbol: 'SOL_USDC', limit: 3 }), 'GET', '/api/v1/trades', null, 'symbol=SOL_USDC&limit=3'],
  ['getHistoricalTrades', (c) => c.getHistoricalTrades({ symbol: 'SOL_USDC', limit: 3, offset: 9 }), 'GET', '/api/v1/trades/history', null, 'symbol=SOL_USDC&limit=3&offset=9'],
  ['getBorrowLendMarkets', (c) => c.getBorrowLendMarkets(), 'GET', '/api/v1/borrowLend/markets', null],
  ['getBorrowLendMarketsHistory', (c) => c.getBorrowLendMarketsHistory({ interval: '1w', symbol: 'USDC' }), 'GET', '/api/v1/borrowLend/markets/history', null, 'interval=1w&symbol=USDC'],
  ['getApyRates', (c) => c.getApyRates({ tierId: 6 }), 'GET', '/api/v1/borrowLend/apy', null, 'tierId=6'],
  ['getStockSessions', (c) => c.getStockSessions(), 'GET', '/api/v1/stockSessions', null],
  ['getStockHolidays', (c) => c.getStockHolidays(), 'GET', '/api/v1/stockHolidays', null],
  ['getSecurities', (c) => c.getSecurities(), 'GET', '/api/v1/securities', null],
  ['getStockIndicativeQuote', (c) => c.getStockIndicativeQuote({ symbol: 'AAPL', side: 'Bid', quantity: '1.5' }), 'GET', '/api/v1/stockIndicativeQuote', null, 'symbol=AAPL&side=Bid&quantity=1.5'],
  ['getStockCorporateActions', (c) => c.getStockCorporateActions({ symbol: 'MU.US' }), 'GET', '/api/v1/stocks/corporateActions', null, 'symbol=MU.US'],
  // Account
  ['getAccount', (c) => c.getAccount(), 'GET', '/api/v1/account', 'accountQuery'],
  ['updateAccount', (c) => c.updateAccount({ autoLend: true, leverageLimit: '5' }), 'PATCH', '/api/v1/account', 'accountUpdate', 'autoLend=true&leverageLimit=5'],
  ['getMaxBorrowQuantity', (c) => c.getMaxBorrowQuantity({ symbol: 'USDC' }), 'GET', '/api/v1/account/limits/borrow', 'maxBorrowQuantity', 'symbol=USDC'],
  [
    'getMaxOrderQuantity',
    (c) => c.getMaxOrderQuantity({ symbol: 'SOL_USDC', side: 'Ask', price: '150', reduceOnly: true, autoBorrow: false, autoBorrowRepay: true, autoLendRedeem: false }),
    'GET',
    '/api/v1/account/limits/order',
    'maxOrderQuantity',
    'autoBorrow=false&autoBorrowRepay=true&autoLendRedeem=false&price=150&reduceOnly=true&side=Ask&symbol=SOL_USDC',
  ],
  ['getMaxWithdrawalQuantity', (c) => c.getMaxWithdrawalQuantity({ symbol: 'USDC', autoBorrow: true, autoLendRedeem: true }), 'GET', '/api/v1/account/limits/withdrawal', 'maxWithdrawalQuantity', 'autoBorrow=true&autoLendRedeem=true&symbol=USDC'],
  // Capital
  ['convertDust', (c) => c.convertDust({ symbol: 'BONK' }), 'POST', '/api/v1/account/convertDust', 'convertDust', 'symbol=BONK'],
  ['getBalances', (c) => c.getBalances(), 'GET', '/api/v1/capital', 'balanceQuery'],
  ['getCollateral', (c) => c.getCollateral(), 'GET', '/api/v1/capital/collateral', 'collateralQuery'],
  [
    'getDeposits',
    (c) => c.getDeposits({ from: 1, to: 2, limit: 3, offset: 4, excludePlatform: true, transactionHash: '0xab' }),
    'GET',
    '/wapi/v1/capital/deposits',
    'depositQueryAll',
    'excludePlatform=true&from=1&limit=3&offset=4&to=2&transactionHash=0xab',
  ],
  ['getDepositAddress', (c) => c.getDepositAddress({ blockchain: 'Solana' }), 'GET', '/wapi/v1/capital/deposit/address', 'depositAddressQuery', 'blockchain=Solana'],
  ['getWithdrawals', (c) => c.getWithdrawals({ id: 7, clientId: 'c1', from: 1, to: 2, limit: 3, offset: 4 }), 'GET', '/wapi/v1/capital/withdrawals', 'withdrawalQueryAll', 'clientId=c1&from=1&id=7&limit=3&offset=4&to=2'],
  [
    'requestWithdrawal',
    (c) => c.requestWithdrawal({ address: 'a', blockchain: 'Solana', quantity: '1', symbol: 'USDC', clientId: 'w1', twoFactorToken: '123456', autoBorrow: true, autoLendRedeem: false }),
    'POST',
    '/wapi/v1/capital/withdrawals',
    'withdraw',
    'address=a&autoBorrow=true&autoLendRedeem=false&blockchain=Solana&clientId=w1&quantity=1&symbol=USDC&twoFactorToken=123456',
  ],
  ['getDustHistory', (c) => c.getDustHistory({ id: 1, symbol: 'BONK', limit: 2, offset: 3, sortDirection: 'Asc' }), 'GET', '/wapi/v1/history/dust', 'dustHistoryQueryAll', 'id=1&limit=2&offset=3&sortDirection=Asc&symbol=BONK'],
  ['getSettlementHistory', (c) => c.getSettlementHistory({ source: 'FundingPayment', limit: 2 }), 'GET', '/wapi/v1/history/settlement', 'settlementHistoryQueryAll', 'limit=2&source=FundingPayment'],
  // Orders
  ['getOrder', (c) => c.getOrder({ symbol: 'SOL_USDC', clientId: 9 }), 'GET', '/api/v1/order', 'orderQuery', 'clientId=9&symbol=SOL_USDC'],
  ['cancelOrder', (c) => c.cancelOrder({ symbol: 'SOL_USDC', clientId: 9 }), 'DELETE', '/api/v1/order', 'orderCancel', 'clientId=9&symbol=SOL_USDC'],
  ['getOpenOrders', (c) => c.getOpenOrders({ symbol: 'SOL_USDC', marketType: 'SPOT' }), 'GET', '/api/v1/orders', 'orderQueryAll', 'marketType=SPOT&symbol=SOL_USDC'],
  ['cancelOpenOrders', (c) => c.cancelOpenOrders({ symbol: 'SOL_USDC', orderType: 'ConditionalOrder' }), 'DELETE', '/api/v1/orders', 'orderCancelAll', 'orderType=ConditionalOrder&symbol=SOL_USDC'],
  [
    'getOrderHistory',
    (c) => c.getOrderHistory({ orderId: '1', strategyId: '2', symbol: 'SOL_USDC', limit: 5, offset: 0, marketType: ['SPOT'], assetClass: 'CRYPTO', sortDirection: 'Desc' }),
    'GET',
    '/wapi/v1/history/orders',
    'orderHistoryQueryAll',
    'assetClass=CRYPTO&limit=5&marketType=SPOT&offset=0&orderId=1&sortDirection=Desc&strategyId=2&symbol=SOL_USDC',
  ],
  ['getFills', (c) => c.getFills({ fillType: 'User', to: 5 }), 'GET', '/wapi/v1/history/fills', 'fillHistoryQueryAll', 'fillType=User&to=5'],
  [
    'executeOrder',
    (c) =>
      c.executeOrder({
        symbol: 'SOL_USDC_PERP',
        side: 'Bid',
        orderType: 'Limit',
        price: '140',
        quantity: '1',
        timeInForce: 'GTC',
        selfTradePrevention: 'RejectBoth',
        slippageTolerance: '5',
        slippageToleranceType: 'TickSize',
      }),
    'POST',
    '/api/v1/order',
    'orderExecute',
    'orderType=Limit&price=140&quantity=1&selfTradePrevention=RejectBoth&side=Bid&slippageTolerance=5&slippageToleranceType=TickSize&symbol=SOL_USDC_PERP&timeInForce=GTC',
  ],
  // Positions
  ['getPositions', (c) => c.getPositions({ symbol: 'SOL_USDC_PERP', marketType: 'PERP' }), 'GET', '/api/v1/position', 'positionQuery', 'marketType=PERP&symbol=SOL_USDC_PERP'],
  ['getPositionHistory', (c) => c.getPositionHistory({ state: 'Closed', marketType: ['PERP', 'DATED'] }), 'GET', '/wapi/v1/history/position', 'positionHistoryQueryAll', 'marketType=PERP&marketType=DATED&state=Closed'],
  ['getFundingPayments', (c) => c.getFundingPayments({ symbol: 'SOL_USDC_PERP', limit: 1 }), 'GET', '/wapi/v1/history/funding', 'fundingHistoryQueryAll', 'limit=1&symbol=SOL_USDC_PERP'],
  // Borrow lend
  ['getBorrowLendPositions', (c) => c.getBorrowLendPositions(), 'GET', '/api/v1/borrowLend/positions', 'borrowLendPositionQuery'],
  ['executeBorrowLend', (c) => c.executeBorrowLend({ symbol: 'USDC', side: 'Lend', quantity: '10' }), 'POST', '/api/v1/borrowLend', 'borrowLendExecute', 'quantity=10&side=Lend&symbol=USDC'],
  [
    'getBorrowLendHistory',
    (c) => c.getBorrowLendHistory({ type: 'BorrowRepay', sources: 'Manual,AutoLend', positionId: 'p', symbol: 'USDC' }),
    'GET',
    '/wapi/v1/history/borrowLend',
    'borrowHistoryQueryAll',
    'positionId=p&sources=Manual,AutoLend&symbol=USDC&type=BorrowRepay',
  ],
  ['getInterestHistory', (c) => c.getInterestHistory({ asset: 'USDC', source: 'BorrowLend' }), 'GET', '/wapi/v1/history/interest', 'interestHistoryQueryAll', 'asset=USDC&source=BorrowLend'],
  ['getBorrowLendPositionHistory', (c) => c.getBorrowLendPositionHistory({ side: 'Borrow', state: 'Open' }), 'GET', '/wapi/v1/history/borrowLend/positions', 'borrowPositionHistoryQueryAll', 'side=Borrow&state=Open'],
  // RFQ
  [
    'submitRfq',
    (c) => c.submitRfq({ symbol: 'AAPL.US_USDC_RFQ', side: 'Bid', quantity: '1', price: '200', executionMode: 'Immediate', orderExpiryTime: 1796420000000, clientId: 3 }),
    'POST',
    '/api/v1/rfq',
    'rfqSubmit',
    'clientId=3&executionMode=Immediate&orderExpiryTime=1796420000000&price=200&quantity=1&side=Bid&symbol=AAPL.US_USDC_RFQ',
  ],
  ['submitQuote', (c) => c.submitQuote({ rfqId: '5', bidPrice: '1', askPrice: '2', autoLend: true }), 'POST', '/api/v1/rfq/quote', 'quoteSubmit', 'askPrice=2&autoLend=true&bidPrice=1&rfqId=5'],
  ['acceptQuote', (c) => c.acceptQuote({ quoteId: '6', rfqId: '5' }), 'POST', '/api/v1/rfq/accept', 'quoteAccept', 'quoteId=6&rfqId=5'],
  ['cancelRfq', (c) => c.cancelRfq({ clientId: 3 }), 'POST', '/api/v1/rfq/cancel', 'rfqCancel', 'clientId=3'],
  ['getOpenRfqs', (c) => c.getOpenRfqs({ rfqId: '5', deferredSettlement: false }), 'GET', '/api/v1/rfqs', 'rfqQuery', 'deferredSettlement=false&rfqId=5'],
  ['getRfqHistory', (c) => c.getRfqHistory({ status: 'Expired', side: 'Ask', deferredSettlement: true }), 'GET', '/wapi/v1/history/rfq', 'rfqHistoryQueryAll', 'deferredSettlement=true&side=Ask&status=Expired'],
  ['getQuoteHistory', (c) => c.getQuoteHistory({ quoteId: '6' }), 'GET', '/wapi/v1/history/quote', 'quoteHistoryQueryAll', 'quoteId=6'],
  [
    'getRfqFillHistory',
    (c) => c.getRfqFillHistory({ fillType: 'CollateralConversion', assetClass: 'STOCK', recurring: false }),
    'GET',
    '/wapi/v1/history/rfq/fill',
    'rfqFillHistoryQueryAll',
    'assetClass=STOCK&fillType=CollateralConversion&recurring=false',
  ],
  ['getQuoteFillHistory', (c) => c.getQuoteFillHistory({ symbol: 'SOL_USDC_RFQ', side: 'Bid' }), 'GET', '/wapi/v1/history/quote/fill', 'quoteFillHistoryQueryAll', 'side=Bid&symbol=SOL_USDC_RFQ'],
];

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

afterEach(() => vi.unstubAllGlobals());

describe('backpack routes: every documented operation', () => {
  it.each(ROWS)('%s', async (_name, call, http, path, instruction, params) => {
    const calls: Call[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, method: init.method ?? 'GET', headers: (init.headers ?? {}) as Record<string, string>, body: init.body as string | undefined });
        return new Response('{}', { status: 200 });
      }),
    );
    await call(new BackpackClient({ apiKey: PUB, secretKey: SEED }, { now: () => NOW }));
    expect(calls).toHaveLength(1);
    const c = calls[0];
    expect(c.method).toBe(http);
    const [base, query] = c.url.split('?');
    expect(base).toBe(`https://api.backpack.exchange${path}`);
    if (!instruction) {
      expect(c.headers['X-API-Key']).toBeUndefined();
      expect(query ?? '').toBe(params ?? '');
      return;
    }
    // Signed: GET params travel in the query exactly as signed; other methods in a JSON body.
    if (http === 'GET') {
      expect(query ?? '').toBe(params ?? '');
      expect(c.body).toBeUndefined();
    } else {
      expect(query).toBeUndefined();
      const body = JSON.parse(c.body ?? '{}') as Record<string, unknown>;
      const fromBody = Object.keys(body)
        .sort()
        .map((k) => `${k}=${String(body[k])}`)
        .join('&');
      expect(fromBody).toBe(params ?? '');
    }
    const middle = params ? `&${params}` : '';
    const expected = `instruction=${instruction}${middle}&timestamp=${NOW}&window=5000`;
    expect(verifySignature(expected, c.headers['X-Signature'], PUB)).toBe(true);
    expect(c.headers).toMatchObject({ 'X-API-Key': PUB, 'X-Timestamp': String(NOW), 'X-Window': '5000' });
  });

  it('covers 64 of the 65 documented operations (all but the session-only liquidation price estimate)', () => {
    const batch = 1; // executeOrders: covered in client.test.ts with the doc batch vector
    expect(ROWS.length + batch).toBe(64);
  });
});
