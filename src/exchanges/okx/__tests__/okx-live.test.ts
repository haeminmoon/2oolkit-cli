import { describe, expect, it } from 'vitest';
import { OkxClient } from '../client';
import { instTypeOf } from '../units';
import { OkxWebSocket, okxWsRoute } from '../ws';

/** Public endpoints added in the 2026-12-05 audit, against the real API (LIVE=1). No credentials are used. */
describe.skipIf(!process.env.LIVE)('okx live: event contracts, grid calculators, block trading, spreads', () => {
  const okx = new OkxClient();

  it('event contracts: series → events → markets; instIds classify as EVENTS', async () => {
    const series = await okx.getEventContractSeries();
    expect(series.length).toBeGreaterThan(0);
    const events = await okx.getEventContractEvents({ seriesId: 'BTC-ABOVE-DAILY', limit: 2 });
    expect(Array.isArray(events)).toBe(true);
    const markets = (await okx.getEventContractMarkets({ seriesId: 'BTC-ABOVE-DAILY', state: 'live', limit: 3 })) as Array<{ instId: string; seriesId: string }>;
    expect(markets.length).toBeGreaterThan(0);
    for (const m of markets) {
      expect(m.seriesId).toBe('BTC-ABOVE-DAILY');
      expect(instTypeOf(m.instId)).toBe('EVENTS');
    }
    const [inst] = await okx.getInstruments({ instType: 'EVENTS', seriesId: 'BTC-ABOVE-DAILY', instId: markets[0].instId });
    expect(inst.instType).toBe('EVENTS');
  });

  it('grid calculators (public GET + public POST that only computes)', async () => {
    const [ai] = await okx.getGridAiParam({ algoOrdType: 'grid', instId: 'BTC-USDT' });
    expect(ai).toMatchObject({ algoOrdType: 'grid', instId: 'BTC-USDT' });
    const minPx = String(Math.floor(Number(ai.minPx)));
    const maxPx = String(Math.ceil(Number(ai.maxPx)));
    const [qty] = await okx.getGridMaxQuantity({ instId: 'BTC-USDT', runType: '1', algoOrdType: 'grid', maxPx, minPx });
    expect(Number(qty.maxGridQty)).toBeGreaterThan(1);
    const [min] = await okx.computeGridMinInvestment({ instId: 'BTC-USDT', algoOrdType: 'grid', maxPx, minPx, gridNum: '10', runType: '1' });
    expect(Array.isArray(min.minInvestmentData)).toBe(true);
    const [rsi] = await okx.getRsiBackTesting({ instId: 'BTC-USDT', timeframe: '15m', thold: '30', timePeriod: '14' });
    expect(Number(rsi.triggerNum)).toBeGreaterThanOrEqual(0);
  });

  it('block trading public data', async () => {
    const tickers = await okx.getBlockTickers({ instType: 'SWAP' });
    expect(tickers.length).toBeGreaterThan(0);
    expect((await okx.getBlockTicker({ instId: 'BTC-USDT-SWAP' }))[0].instId).toBe('BTC-USDT-SWAP');
    expect(Array.isArray(await okx.getRfqPublicTrades({ limit: 2 }))).toBe(true);
    expect(Array.isArray(await okx.getPublicBlockTrades({ instId: 'BTC-USD-SWAP' }))).toBe(true);
  });

  it('spreads: list, book, ticker, trades, candles (recent + history)', async () => {
    const spreads = (await okx.getSpreads({ sprdId: 'BTC-USDT_BTC-USDT-SWAP' })) as Array<{ sprdId: string; legs: unknown[] }>;
    expect(spreads[0].sprdId).toBe('BTC-USDT_BTC-USDT-SWAP');
    expect(spreads[0].legs).toHaveLength(2);
    const [book] = await okx.getSpreadOrderBook({ sprdId: 'BTC-USDT_BTC-USDT-SWAP', sz: 3 });
    expect(Array.isArray(book.bids)).toBe(true);
    expect((await okx.getSpreadTicker({ sprdId: 'BTC-USDT_BTC-USDT-SWAP' }))[0].sprdId).toBe('BTC-USDT_BTC-USDT-SWAP');
    expect(Array.isArray(await okx.getSpreadPublicTrades({ sprdId: 'BTC-USDT_BTC-USDT-SWAP' }))).toBe(true);
    const recent = await okx.getSpreadCandles({ sprdId: 'BTC-USDT_BTC-USDT-SWAP', bar: '1H', limit: 3 });
    expect(recent.length).toBeGreaterThan(0);
    expect(Number(recent[0][0])).toBeGreaterThan(Number(recent[recent.length - 1][0]));
    expect((await okx.getSpreadHistoryCandles({ sprdId: 'BTC-USDT_BTC-USDT-SWAP', bar: '1D', limit: 2 })).length).toBeGreaterThan(0);
  });

  it('business WebSocket: spread book and block tickers push without login', async () => {
    for (const arg of [
      { channel: 'sprd-books5', sprdId: 'BTC-USDT_BTC-USDT-SWAP' },
      { channel: 'block-tickers', instId: 'BTC-USDT-SWAP' },
    ]) {
      const route = okxWsRoute(arg.channel);
      expect(route).toEqual({ endpoint: 'business', login: false });
      const ws = new OkxWebSocket({ url: okx.wsUrl(route.endpoint) });
      const first = new Promise<Record<string, unknown>>((resolve) => ws.once('push', resolve));
      await ws.connect();
      await ws.subscribe([arg]);
      const msg = await first;
      expect((msg.arg as { channel: string }).channel).toBe(arg.channel);
      ws.close();
    }
  });
});
