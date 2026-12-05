import { describe, expect, it } from 'vitest';
import { UpbitClient } from '../client';
import { buildUpbitSubscription } from '../ws';

/** Public endpoints only (LIVE=1). Never sends authenticated requests. */
describe.skipIf(!process.env.LIVE)('upbit live (public)', () => {
  const client = new UpbitClient();

  it('lists markets with event flags', async () => {
    const markets = await client.getMarkets(true);
    const btc = markets.find((m) => m.market === 'KRW-BTC');
    expect(btc?.market_event).toBeDefined();
  });

  it('second, minute and day candles', async () => {
    const [s] = await client.getCandles('seconds', { market: 'KRW-BTC', count: 1 });
    const m = await client.getCandles('minutes', { market: 'KRW-BTC', minutes: 240, count: 2 });
    const [d] = await client.getCandles('days', { market: 'BTC-ETH', count: 1, convertingPriceUnit: 'KRW' });
    expect(s.market).toBe('KRW-BTC');
    expect(m).toHaveLength(2);
    expect(d.converted_trade_price).toBeGreaterThan(0);
  });

  it('trades paginate with the exact sequential_id cursor', async () => {
    const first = await client.getTrades({ market: 'KRW-BTC', count: 3 });
    expect(first).toHaveLength(3);
    const cursor = first[2].sequential_id;
    const next = await client.getTrades({ market: 'KRW-BTC', count: 2, cursor });
    expect(next.map((t) => String(t.sequential_id))).not.toContain(String(cursor));
  });

  it('tickers, orderbook with count, instruments', async () => {
    const all = await client.getTickerAll(['KRW']);
    expect(all.length).toBeGreaterThan(50);
    const [ob] = await client.getOrderbook(['KRW-BTC'], undefined, 3);
    expect(ob.orderbook_units).toHaveLength(3);
    const [inst] = (await client.getOrderbookInstruments(['KRW-BTC'])) as Array<{ tick_size: string }>;
    expect(Number(inst.tick_size)).toBeGreaterThan(0);
    expect(client.lastRateLimit?.group).toBe('orderbook');
  });

  it('rejects a bad market with ExchangeError', async () => {
    await expect(client.getTicker(['KRW-NOPE_NOT_LISTED'])).rejects.toThrow(/upbit/);
  });

  it('week, month and year candles; deprecated supported_levels; ticker for two pairs', async () => {
    const [w] = await client.getCandles('weeks', { market: 'KRW-BTC', count: 1 });
    const [mo] = await client.getCandles('months', { market: 'KRW-BTC', count: 1 });
    const [y] = await client.getCandles('years', { market: 'KRW-BTC', count: 1 });
    for (const c of [w, mo, y]) expect(c).toMatchObject({ market: 'KRW-BTC' });
    expect(w.first_day_of_period).toBeDefined();
    const [lv] = (await client.getOrderbookSupportedLevels(['KRW-BTC'])) as Array<{ market: string; supported_levels: unknown[] }>;
    expect(lv.market).toBe('KRW-BTC');
    expect(Array.isArray(lv.supported_levels)).toBe(true);
    const tickers = await client.getTicker(['KRW-BTC', 'KRW-ETH']);
    expect(tickers.map((t) => t.market).sort()).toEqual(['KRW-BTC', 'KRW-ETH']);
  });

  it('error frames: Quotation errors keep the numeric error.name and the HTTP status', async () => {
    const err = await client.getCandles('minutes', { market: 'KRW-BTC', minutes: 1, count: 1, to: 'not-a-date' }).catch((e) => e);
    expect(err).toMatchObject({ exchange: 'upbit' });
    expect(typeof err.status).toBe('number');
  });

  it('websocket orderbook with .N depth and candle.1s snapshots', async () => {
    const first = (types: Parameters<typeof buildUpbitSubscription>[0]) =>
      new Promise<any>((resolve, reject) => {
        const s = client.stream('public', buildUpbitSubscription(types), {
          onMessage: (m) => {
            resolve(m);
            s.close();
          },
          onError: reject,
        });
        setTimeout(() => reject(new Error('timeout')), 15_000);
      });
    const ob = await first([{ type: 'orderbook', codes: ['KRW-BTC.5'], is_only_snapshot: true }]);
    expect(ob).toMatchObject({ type: 'orderbook', code: 'KRW-BTC' });
    expect(ob.orderbook_units).toHaveLength(5);
    const candle = await first([{ type: 'candle.1s', codes: ['KRW-BTC'], is_only_snapshot: true }]);
    expect(candle).toMatchObject({ type: 'candle.1s', code: 'KRW-BTC' });
  });

  it('websocket ticker snapshot', async () => {
    const msg = await new Promise<any>((resolve, reject) => {
      const s = client.stream('public', buildUpbitSubscription([{ type: 'ticker', codes: ['KRW-BTC'], is_only_snapshot: true }]), {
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
});
