import { describe, expect, it } from 'vitest';
import { BithumbClient } from '../client';
import { buildBithumbSubscription } from '../ws';

/** Public endpoints only (LIVE=1). Never sends authenticated requests. */
describe.skipIf(!process.env.LIVE)('bithumb live (public)', () => {
  const client = new BithumbClient();

  it('markets with warning flag, ticker, orderbook', async () => {
    const markets = await client.getMarkets(true);
    expect(markets.find((m) => m.market === 'KRW-BTC')?.market_warning).toBeDefined();
    const [t] = await client.getTicker(['KRW-BTC']);
    expect(t.trade_price).toBeGreaterThan(0);
    const [ob] = await client.getOrderbook(['KRW-BTC']);
    expect(ob.orderbook_units.length).toBeGreaterThan(0);
  });

  it('candles: minutes, days with converted price', async () => {
    expect(await client.getCandles('minutes', { market: 'KRW-BTC', minutes: 3, count: 2 })).toHaveLength(2);
    const [d] = await client.getCandles('days', { market: 'BTC-ETH', count: 1, convertingPriceUnit: 'KRW' });
    expect(d.converted_trade_price).toBeGreaterThan(0);
  });

  it('trades paginate with the exact sequential_id cursor', async () => {
    const first = await client.getTrades({ market: 'KRW-BTC', count: 3 });
    expect(first).toHaveLength(3);
    const next = await client.getTrades({ market: 'KRW-BTC', count: 2, cursor: first[2].sequential_id });
    expect(next.map((x) => String(x.sequential_id))).not.toContain(String(first[2].sequential_id));
  });

  it('warnings, notices, fees', async () => {
    expect(Array.isArray(await client.getWarnings())).toBe(true);
    expect(await client.getNotices(2)).toHaveLength(2);
    const [btc] = (await client.getFees('BTC')) as Array<{ currency: string; networks: unknown[] }>;
    expect(btc.currency).toBe('BTC');
    expect(btc.networks.length).toBeGreaterThan(0);
  });

  it('candles: weeks / months; market list without details omits market_warning', async () => {
    const [w] = await client.getCandles('weeks', { market: 'KRW-BTC', count: 1 });
    expect(w.market).toBe('KRW-BTC');
    expect(await client.getCandles('months', { market: 'KRW-ETH', count: 2 })).toHaveLength(2);
    const plain = await client.getMarkets();
    expect(plain.find((m) => m.market === 'KRW-BTC')?.market_warning).toBeUndefined();
  });

  it('orderbook for several markets; trades a day back', async () => {
    const books = await client.getOrderbook(['KRW-BTC', 'BTC-ETH']);
    expect(books.map((b) => b.market).sort()).toEqual(['BTC-ETH', 'KRW-BTC']);
    const old = await client.getTrades({ market: 'KRW-BTC', count: 2, daysAgo: 1 });
    expect(old.length).toBeGreaterThan(0);
  });

  it('x-ratelimit-* headers are tracked (undocumented)', async () => {
    const c = new BithumbClient();
    await c.getTicker(['KRW-BTC']);
    expect(c.lastRateLimit?.burstCapacity).toBeGreaterThan(0);
    expect(c.lastRateLimit?.remaining).toBeGreaterThanOrEqual(0);
  });

  it('legacy public candlestick: 6h / 12h intervals the JWT API lacks; bad coin → 5500', async () => {
    const six = await client.getLegacyCandlestick('BTC', 'KRW', '6h', 3);
    expect(six).toHaveLength(3);
    expect(six[1][0] - six[0][0]).toBe(6 * 3600 * 1000);
    const twelve = await client.getLegacyCandlestick('ETH', 'KRW', '12h', 2);
    expect(twelve[1][0] - twelve[0][0]).toBe(12 * 3600 * 1000);
    await expect(client.getLegacyCandlestick('NOT_A_COIN', 'KRW', '24h', 1)).rejects.toMatchObject({ code: '5500' });
  });

  it('bad market → ExchangeError', async () => {
    await expect(client.getTicker(['KRW-NOT_A_COIN'])).rejects.toThrow(/bithumb/);
  });

  it('websocket ticker snapshot', async () => {
    const msg = await new Promise<any>((resolve, reject) => {
      const s = client.stream('public', buildBithumbSubscription([{ type: 'ticker', codes: ['KRW-BTC'], isOnlySnapshot: true }]), {
        onMessage: (m) => {
          resolve(m);
          s.close();
        },
        onError: reject,
      });
      setTimeout(() => reject(new Error('timeout')), 15_000);
    });
    expect(msg).toMatchObject({ type: 'ticker', code: 'KRW-BTC', stream_type: 'SNAPSHOT' });
  });

  it('websocket orderbook `CODE.N` unit count and trade sequential_id kept exact', async () => {
    const first = (types: Parameters<typeof buildBithumbSubscription>[0]) =>
      new Promise<any>((resolve, reject) => {
        const s = client.stream('public', buildBithumbSubscription(types), {
          onMessage: (m) => {
            resolve(m);
            s.close();
          },
          onError: reject,
        });
        setTimeout(() => reject(new Error('timeout')), 15_000);
      });
    const book = await first([{ type: 'orderbook', codes: ['KRW-BTC.3'], isOnlySnapshot: true }]);
    expect(book.orderbook_units).toHaveLength(3);
    const trade = await first([{ type: 'trade', codes: ['KRW-BTC'], isOnlySnapshot: true }]);
    expect(['string', 'number']).toContain(typeof trade.sequential_id);
    if (typeof trade.sequential_id === 'number') expect(Number.isSafeInteger(trade.sequential_id)).toBe(true);
  });
});
