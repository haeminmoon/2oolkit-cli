import { describe, expect, it } from 'vitest';
import { QfexClient } from '../client';
import { checkOrderAgainstMarket, roundToTick } from '../orders';

/** Public endpoints only (LIVE=1). Never authenticated. */
describe.skipIf(!process.env.LIVE)('qfex live (public)', () => {
  const client = new QfexClient();
  const HOUR = 3_600_000;

  it('refdata + contracts', async () => {
    const m = await client.getMarket('AAPL-USD');
    expect(m.tick_size).toMatch(/^\d/);
    expect(m.lot_size).toMatch(/^\d/);
    const price = roundToTick(m.min_price, m.tick_size, 'ceil');
    expect(checkOrderAgainstMarket(m, { orderType: 'LIMIT', side: 'BUY', quantity: m.min_quantity, price }).errors).toEqual([]);
    const [c] = await client.getContracts('AAPL-USD');
    expect(c.ticker_id).toBe('AAPL-USD');
    expect(Number(c.last_price)).toBeGreaterThan(0);
  });

  it('order book, BBO, candles', async () => {
    const book = await client.getOrderbook('AAPL-USD');
    expect(book.ticker_id).toBe('AAPL-USD');
    const bbo = await client.getBbo('AAPL-USD');
    expect(Number(bbo.ask)).toBeGreaterThan(Number(bbo.bid));
    const candles = await client.getCandles('AAPL-USD', { resolution: '5MINS', from: Date.now() - HOUR });
    expect(candles.length).toBeGreaterThan(5);
    expect(candles[0].resolution).toBe('5MINS');
  });

  it('historic series, leverage tiers, funding schedule', async () => {
    const from = Date.now() - 6 * HOUR;
    expect((await client.getFundingHistory('AAPL-USD', { intervalMinutes: 60, from })).length).toBeGreaterThan(0);
    expect((await client.getOpenInterestHistory('AAPL-USD', { intervalMinutes: 60, from })).length).toBeGreaterThan(0);
    expect((await client.getUnderlierHistory('AAPL-USD', { interval: '1h', from })).length).toBeGreaterThan(0);
    const [lev] = (await client.getLeverageLimits('AAPL-USD')) as Array<{ symbol: string }>;
    expect(lev.symbol).toBe('AAPL-USD');
    expect((await client.getFundingSchedules('AAPL-USD')).length).toBe(1);
    const metrics = (await client.getExchangeMetrics({ from, intervalMinutes: 60 })) as { data: unknown[] };
    expect(metrics.data.length).toBeGreaterThan(0);
  });

  it('remaining public REST endpoints: taker volume, long/short, settlement, holidays, calendar, leaderboard', async () => {
    const from = Date.now() - 6 * HOUR;
    expect(Array.isArray(await client.getTakerVolumeHistory('AAPL-USD', { intervalMinutes: 60, from }))).toBe(true);
    expect(Array.isArray(await client.getLongShortHistory('AAPL-USD', { interval: '1h', from }))).toBe(true);
    const settle = (await client.getSettlementPrices({ limit: 2 })) as { data: unknown[] };
    expect(Array.isArray(settle.data)).toBe(true);
    const cal = (await client.getSettlementCalendar({ symbol: 'US500-USD' })) as { qfex_symbol?: string };
    expect(cal.qfex_symbol).toBe('US500-USD');
    const hol = (await client.getMarketHolidays({ from: '2026-12-01', to: '2026-12-31', market: 'us_equities' })) as { holidays: Array<{ market: string }> };
    expect(hol.holidays.every((h) => h.market === 'us_equities')).toBe(true);
    const ev = (await client.getCalendar({ from: '2026-12-01', to: '2026-12-07' })) as Record<string, unknown>;
    expect(ev).toHaveProperty('earnings');
    expect(ev).toHaveProperty('economic');
    const lb = (await client.getLeaderboard({ duration: '1w' })) as { data: unknown[] };
    expect(Array.isArray(lb.data)).toBe(true);
  });

  it('builder wallet message (public): SIWE text for the address, builder code and domain', async () => {
    const address = '0x0000000000000000000000000000000000000001';
    // a made-up builder code: the endpoint writes the message for any well-formed one (live probe 2026-12-15)
    const builderCode = '11111111-1111-4111-8111-111111111111';
    const { message } = await client.getBuilderWalletMessage({ address, builderCode, domain: 'example.com' });
    expect(message.startsWith('example.com wants you to sign in with your Ethereum account:')).toBe(true);
    expect(message).toContain(address);
    expect(message).toContain(builderCode);
    expect(message).toMatch(/Expiration Time: /);
  });

  it('market-data WebSocket delivers bbo and candles', async () => {
    const stream = client.createMarketStream({ autoReconnect: false });
    const got = new Set<string>();
    await stream.connect();
    const done = new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout; got ${[...got].join(',')}`)), 15_000);
      stream.on('message', (m: { type: string; symbol: string }) => {
        expect(m.symbol).toBe('AAPL-USD');
        got.add(m.type);
        if (got.has('bbo') && got.has('candle')) {
          clearTimeout(t);
          resolve();
        }
      });
      stream.on('errorFrame', (e) => reject(new Error(JSON.stringify(e))));
    });
    stream.subscribe({ channels: ['bbo'], symbols: ['AAPL-USD'] });
    stream.subscribe({ channels: ['candle'], symbols: ['AAPL-USD'], intervals: ['1MIN'] });
    try {
      await done;
    } finally {
      await stream.close();
    }
  });
});
