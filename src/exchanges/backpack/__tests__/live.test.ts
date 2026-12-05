import { describe, expect, it } from 'vitest';
import { BackpackClient } from '../client';
import { BackpackWebSocket, type BackpackStreamMessage } from '../ws';

/** Public endpoints only (LIVE=1). Never sends authenticated requests. */
describe.skipIf(!process.env.LIVE)('backpack live (public)', () => {
  const client = new BackpackClient();

  it('status, ping, time', async () => {
    expect(await client.getStatus()).toMatchObject({ status: expect.stringMatching(/Ok|Maintenance/) });
    expect(await client.ping()).toBe('pong');
    expect(Math.abs((await client.getTime()) as number - Date.now())).toBeLessThan(60_000);
  });

  it('markets with repeated marketType and a single market', async () => {
    const perps = (await client.getMarkets({ marketType: ['PERP'] })) as Array<{ symbol: string; marketType: string }>;
    expect(perps.length).toBeGreaterThan(0);
    expect(perps.every((m) => m.marketType === 'PERP')).toBe(true);
    const m = (await client.getMarket('SOL_USDC_PERP')) as { symbol: string; filters: { price: { tickSize: string } } };
    expect(m.symbol).toBe('SOL_USDC_PERP');
    expect(typeof m.filters.price.tickSize).toBe('string');
  });

  it('ticker, depth, trades, mark price, open interest, funding rates', async () => {
    expect(await client.getTicker({ symbol: 'SOL_USDC' })).toMatchObject({ symbol: 'SOL_USDC', lastPrice: expect.any(String) });
    const depth = (await client.getDepth({ symbol: 'SOL_USDC', limit: '5' })) as { asks: string[][]; bids: string[][] };
    expect(depth.asks.length).toBeLessThanOrEqual(5);
    expect(typeof depth.bids[0][0]).toBe('string');
    expect(((await client.getRecentTrades({ symbol: 'SOL_USDC', limit: 3 })) as unknown[]).length).toBe(3);
    expect(((await client.getHistoricalTrades({ symbol: 'SOL_USDC', limit: 2, offset: 10 })) as unknown[]).length).toBe(2);
    expect(await client.getMarkPrices({ symbol: 'SOL_USDC_PERP' })).toEqual([expect.objectContaining({ symbol: 'SOL_USDC_PERP' })]);
    expect(await client.getOpenInterest({ symbol: 'SOL_USDC_PERP' })).toEqual([expect.objectContaining({ symbol: 'SOL_USDC_PERP' })]);
    expect(((await client.getFundingIntervalRates({ symbol: 'SOL_USDC_PERP', limit: 2 })) as unknown[]).length).toBe(2);
  });

  it('klines: 2000-bar cap and paginated range', async () => {
    const now = Math.floor(Date.now() / 1000);
    await expect(client.getKlines({ symbol: 'SOL_USDC', interval: '1m', startTime: now - 2100 * 60, endTime: now })).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_CLIENT_REQUEST',
    });
    const bars = await client.getKlinesRange({ symbol: 'SOL_USDC', interval: '1m', startTime: now - 2100 * 60, endTime: now, maxBars: 2050 });
    expect(bars.length).toBe(2050);
    expect(bars[0].start < bars[bars.length - 1].start).toBe(true);
  });

  it('assets, collateral params, wallets, borrow-lend markets, stocks', async () => {
    expect(((await client.getAssets()) as unknown[]).length).toBeGreaterThan(0);
    expect(((await client.getCollateralParameters()) as unknown[]).length).toBeGreaterThan(0);
    expect(((await client.getWallets()) as unknown[]).length).toBeGreaterThan(0);
    expect(((await client.getBorrowLendMarkets()) as unknown[]).length).toBeGreaterThan(0);
    expect(await client.getApyRates()).toHaveProperty('borrowLend');
    expect(((await client.getBorrowLendMarketsHistory({ interval: '1d', symbol: 'USDC' })) as unknown[]).length).toBeGreaterThan(0);
    expect(((await client.getStockSessions()) as unknown[]).length).toBeGreaterThan(0);
    expect(Array.isArray(await client.getStockHolidays())).toBe(true);
    expect(((await client.getSecurities()) as unknown[]).length).toBeGreaterThan(0);
    expect(await client.getStockIndicativeQuote({ symbol: 'AAPL', side: 'Bid', quantity: '1' })).toHaveProperty('available');
    expect(Array.isArray(await client.getStockCorporateActions())).toBe(true);
  });

  it('estimated borrow liquidation price needs a session: 401 without auth and no signing instruction documented', async () => {
    const borrow = Buffer.from(JSON.stringify({ symbol: 'SOL', side: 'Borrow', quantity: '1' })).toString('base64');
    await expect(client.request('GET', '/api/v1/borrowLend/position/liquidationPrice', { borrow })).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
  });

  it('websocket: PING is accepted silently and the connection keeps streaming', async () => {
    const ws = new BackpackWebSocket();
    await ws.connect();
    const errors: unknown[] = [];
    ws.on('error', (e) => errors.push(e));
    ws.ping();
    const msg = await new Promise<BackpackStreamMessage>((resolve) => {
      ws.on('message', resolve);
      ws.subscribe(['bookTicker.SOL_USDC']);
    });
    expect(msg.stream).toBe('bookTicker.SOL_USDC');
    expect(errors).toEqual([]);
    ws.close();
  });

  it('websocket: public bookTicker message and server error for a bad symbol', async () => {
    const ws = new BackpackWebSocket();
    await ws.connect();
    const msg = await new Promise<BackpackStreamMessage>((resolve, reject) => {
      ws.on('message', resolve);
      ws.on('error', reject);
      ws.subscribe(['bookTicker.SOL_USDC']);
    });
    expect(msg.stream).toBe('bookTicker.SOL_USDC');
    expect(msg.data).toMatchObject({ e: 'bookTicker', s: 'SOL_USDC' });
    ws.removeAllListeners('message');
    ws.removeAllListeners('error');
    const err = await new Promise<{ code?: number }>((resolve) => {
      ws.on('error', resolve);
      ws.subscribe(['bookTicker.NOPE_USDC']);
    });
    expect(err.code).toBe(4014);
    ws.close();
  });
});
