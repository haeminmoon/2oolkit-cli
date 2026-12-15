import { describe, expect, it } from 'vitest';
import { PacificaClient } from '../client';
import { pacificaChannels, PacificaWsClient } from '../ws';

/** Public endpoints only (no keys). Account-scoped GETs are unauthenticated; a public vault address is used. */
describe.skipIf(!process.env.LIVE)('pacifica live (public)', () => {
  const c = new PacificaClient();

  it('market info, prices, book, trades', async () => {
    const info = (await c.getMarketInfo()) as Array<{ symbol: string; tick_size: string; instrument_type: string }>;
    expect(info.find((m) => m.symbol === 'BTC')?.tick_size).toBeTruthy();
    const prices = (await c.getPrices()) as Array<{ symbol: string; mark: string }>;
    expect(Number(prices.find((p) => p.symbol === 'BTC')?.mark)).toBeGreaterThan(0);
    const book = (await c.getOrderbook({ symbol: 'BTC', aggLevel: 10 })) as { s: string; l: unknown[][] };
    expect(book.s).toBe('BTC');
    expect(book.l).toHaveLength(2);
    const trades = (await c.getRecentTrades('BTC')) as { data: unknown[]; last_order_id: number };
    expect(Array.isArray(trades.data)).toBe(true);
  });

  it('candles (single + paginated), funding with cursor, fees, spot, loan pool', async () => {
    const end = Date.now();
    const candles = (await c.getCandles({ symbol: 'BTC', interval: '1h', startTime: end - 5 * 3_600_000 })) as Array<{ t: number }>;
    expect(candles.length).toBeGreaterThan(0);
    const many = await c.getCandlesPaginated({ symbol: 'ETH', interval: '1m', startTime: end - 5000 * 60_000, endTime: end, maxBars: 4500 });
    // A minute without a trade has no trade candle (live probe 2026-12-15: 4,372 of 5,000 minutes), so the bars are
    // on the minute and in order, not evenly spaced. That a second window was read shows in the time they span.
    expect(many.length).toBeGreaterThan(2000);
    expect(many[many.length - 1].t - many[0].t).toBeGreaterThan(3999 * 60_000);
    expect(many.every((bar, i) => i === 0 || (bar.t > many[i - 1].t && (bar.t - many[i - 1].t) % 60_000 === 0))).toBe(true);
    const funding = (await c.getFundingRateHistory({ symbol: 'BTC', limit: 2 })) as { data: unknown[]; next_cursor: string; has_more: boolean };
    expect(funding.data).toHaveLength(2);
    expect(funding.next_cursor).toBeTruthy();
    expect(((await c.getFeeLevels()) as unknown[]).length).toBeGreaterThan(0);
    expect(Array.isArray(await c.getSpotAssets())).toBe(true);
    expect((await c.getBridgeParameters('SOL')) as { symbol: string }).toMatchObject({ symbol: 'SOL' });
    expect((await c.getLoanPool()) as object).toHaveProperty('utilization');
  });

  it('account-scoped reads for a public vault address', async () => {
    const vaults = (await c.listVaults()) as { lakes: Array<{ address: string; manager: string | null }> };
    const account = vaults.lakes.find((l) => l.manager)?.manager ?? vaults.lakes[0].address;
    expect(await c.getAccountInfo({ account })).toHaveProperty('balance');
    expect(await c.getAccountSettings(account)).toHaveProperty('margin_settings');
    expect(await c.getPositions(account)).toHaveProperty('last_order_id');
    expect(await c.getOrderHistory({ account, limit: 1 })).toHaveProperty('has_more');
    expect(await c.getOpenOrderStrategies({ account, limit: 1 })).toHaveProperty('strategies');
    expect(await c.getTwapRecords({ account })).toHaveProperty('records');
    expect(Array.isArray(await c.getPositionLiquidationPrices({ account }))).toBe(true);
  });

  it('builder code: trades by code without an account (docs: account optional), approvals row shape', async () => {
    // a code nobody owns: each of these endpoints answers with an empty page for it (live probe 2026-12-15)
    const code = 'NOSUCHCODE1';
    const page = (await c.getTradeHistory({ builderCode: code, limit: 1 })) as { data: Array<{ symbol: string }>; has_more: boolean };
    expect(Array.isArray(page.data)).toBe(true);
    expect(page).toHaveProperty('has_more');
    const vaults = (await c.listVaults()) as { lakes: Array<{ address: string }> };
    expect(Array.isArray(await c.getBuilderCodeApprovals(vaults.lakes[0].address))).toBe(true);
    const bt = (await c.getBuilderTrades({ builderCode: code, limit: 1 })) as { data: Array<{ builder_fee: string }>; has_more: boolean };
    expect(bt.data.length).toBeLessThanOrEqual(1);
    expect(bt).toHaveProperty('has_more');
    expect(await c.getBuilderCodeLeaderboard(code)).toBeTruthy();
    expect(Array.isArray(await c.getBuilderOverview(vaults.lakes[0].address))).toBe(true);
  });

  it('error envelope → ExchangeError', async () => {
    await expect(c.getAccountInfo({ account: 'x' })).rejects.toThrow(/\[pacifica\]/);
  });

  it('websocket bbo (compressed)', async () => {
    const ws = new PacificaWsClient({ compress: true, reconnect: false });
    const got = new Promise<{ s: string; b: string }>((resolve) => ws.once('bbo', resolve));
    ws.subscribe(pacificaChannels.bbo('BTC'));
    await ws.connect();
    const bbo = await got;
    ws.close();
    expect(bbo.s).toBe('BTC');
    expect(Number(bbo.b)).toBeGreaterThan(0);
  });
});
