import { describe, expect, it } from 'vitest';
import { BybitClient } from '../client';
import { FullOrderbookSync, applyOrderbookPush, getOrderbookLevels, orderbookTopic, publicTradeTopic, orderbookFullTopic } from '../helpers';
import type { BybitLocalOrderbook } from '../types';
import { BybitWebSocket, isWsSubscribeAck } from '../ws';

/** Public endpoints only (mainnet). Run with LIVE=1. */
describe.skipIf(!process.env.LIVE)('bybit live (public)', () => {
  const c = new BybitClient();

  it('server time and clock offset', async () => {
    const t = await c.getServerTime();
    expect(Number(t.timeSecond)).toBeGreaterThan(1_700_000_000);
    const offset = await c.syncServerTime();
    expect(Math.abs(offset)).toBeLessThan(60_000);
  });

  it('tickers (linear, spot, inverse) and quote helper', async () => {
    const lin = await c.getTickers({ category: 'linear', symbol: 'BTCUSDT' });
    expect(lin.list[0].symbol).toBe('BTCUSDT');
    expect(lin.list[0].fundingRate).toMatch(/^-?\d/);
    const spot = await c.getTickers({ category: 'spot', symbol: 'ETHUSDT' });
    expect(Number(spot.list[0].lastPrice)).toBeGreaterThan(0);
    const inv = await c.getTickers({ category: 'inverse', symbol: 'BTCUSD' });
    expect(inv.list[0].symbol).toBe('BTCUSD');
    const q = await c.getTicker('linear', 'BTCUSDT');
    expect(q && Number(q.askPrice) >= Number(q.bidPrice)).toBe(true);
    expect(await c.getTicker('linear', 'NOPEUSDT')).toBeNull();
  });

  it('instruments: single, cached, unknown → null, full pagination', async () => {
    const info = await c.getInstrumentCached('linear', 'BTCUSDT');
    expect(info.priceFilter.tickSize).toMatch(/^0\.\d+$/);
    expect(await c.getInstrumentCached('linear', 'btcusdt')).toBe(info);
    expect(await c.findInstrument('linear', 'NOPEUSDT')).toBeNull();
    expect(await c.getFundingIntervalMin('BTCUSDT')).toBeGreaterThan(0);
    const all = await c.getAllInstruments('linear');
    expect(all.length).toBeGreaterThan(500);
    expect(new Set(all.map((i) => i.symbol)).size).toBe(all.length);
    await expect(c.assertSymbolsTradable('linear', ['BTCUSDT', 'NOPEUSDT'])).rejects.toThrow(/NOPEUSDT: not listed/);
  });

  it('klines (last / mark / index / premium) newest first', async () => {
    const k = await c.getKline({ category: 'linear', symbol: 'BTCUSDT', interval: '60', limit: 3 });
    expect(k.list).toHaveLength(3);
    expect(Number(k.list[0][0])).toBeGreaterThan(Number(k.list[1][0]));
    const m = await c.getMarkPriceKline({ category: 'linear', symbol: 'BTCUSDT', interval: 'D', limit: 2 });
    expect(m.list[0]).toHaveLength(5);
    const i = await c.getIndexPriceKline({ category: 'inverse', symbol: 'BTCUSD', interval: '15', limit: 2 });
    expect(i.list).toHaveLength(2);
    const p = await c.getPremiumIndexPriceKline({ symbol: 'BTCUSDT', interval: '5', limit: 2 });
    expect(p.list).toHaveLength(2);
  });

  it('orderbooks', async () => {
    const ob = await c.getOrderbook({ category: 'linear', symbol: 'BTCUSDT', limit: 5 });
    expect(ob.b.length).toBeGreaterThan(0);
    expect(Number(ob.a[0][0])).toBeGreaterThan(Number(ob.b[0][0]));
    const full = await c.getFullOrderbook({ category: 'spot', symbol: 'ETHUSDT' });
    expect(full.b.length).toBeGreaterThan(5);
  });

  it('derivatives market data: funding, OI (cursor round-trip), risk limit, insurance, ADL, price limit, ratio, delivery', async () => {
    const f = await c.getFundingRateHistory({ category: 'linear', symbol: 'BTCUSDT', limit: 2 });
    expect(f.list).toHaveLength(2);
    const p1 = await c.getOpenInterest({ category: 'linear', symbol: 'BTCUSDT', intervalTime: '5min', limit: 2 });
    expect(p1.nextPageCursor).toBeTruthy();
    const p2 = await c.getOpenInterest({ category: 'linear', symbol: 'BTCUSDT', intervalTime: '5min', limit: 2, cursor: p1.nextPageCursor });
    expect(Number(p2.list[0].timestamp)).toBeLessThan(Number(p1.list[1].timestamp));
    const rl = await c.getRiskLimit({ category: 'linear', symbol: 'BTCUSDT' });
    expect(rl.list[0].maxLeverage).toBeTruthy();
    const ins = await c.getInsurance({ coin: 'USDT' });
    expect(ins.list.length).toBeGreaterThan(0);
    const adl = await c.getAdlAlert({ symbol: 'BTCUSDT' });
    expect(adl.list[0].symbol).toBe('BTCUSDT');
    const lim = await c.getOrderPriceLimit({ category: 'linear', symbol: 'BTCUSDT' });
    expect(Number(lim.buyLmt)).toBeGreaterThan(Number(lim.sellLmt));
    const ratio = await c.getLongShortRatio({ category: 'linear', symbol: 'BTCUSDT', period: '1h', limit: 2 });
    expect(ratio.list).toHaveLength(2);
    const del = await c.getDeliveryPrice({ category: 'inverse', limit: 1 });
    expect(Array.isArray(del.list)).toBe(true);
    const trades = await c.getRecentTrades({ category: 'spot', symbol: 'BTCUSDT', limit: 3 });
    expect(trades.list).toHaveLength(3);
  });

  it('misc public: index components, fee groups, system status, announcements, spot margin data', async () => {
    const idx = await c.getIndexPriceComponents({ indexName: 'BTCUSDT' });
    expect(idx).toHaveProperty('components');
    expect(await c.getFeeGroupInfo()).toHaveProperty('list');
    expect(await c.getSystemStatus()).toHaveProperty('list');
    const ann = await c.getAnnouncements({ locale: 'en-US', limit: 1 });
    expect(ann.list.length).toBe(1);
    expect(await c.getSpotMarginTieredCollateralRatio({ currency: 'BTC' })).toHaveProperty('list');
  });

  it('public WS: subscribe ack, trades push, orderbook snapshot → local book', async () => {
    const ws = new BybitWebSocket({ channel: 'linear', reconnect: false });
    const acks: boolean[] = [];
    let trades = 0;
    let book: BybitLocalOrderbook | undefined;
    ws.on('message', (m) => {
      const a = isWsSubscribeAck(m);
      if (a !== null) acks.push(a);
    });
    const done = new Promise<void>((resolve) => {
      ws.on('data', (m: any) => {
        if (m.topic.startsWith('publicTrade.')) trades++;
        if (m.topic.startsWith('orderbook.')) book = applyOrderbookPush(book, m);
        if (trades > 0 && book) resolve();
      });
    });
    await ws.connect();
    ws.subscribe([publicTradeTopic('BTCUSDT'), orderbookTopic('BTCUSDT', 50)]);
    await Promise.race([done, new Promise((_, rej) => setTimeout(() => rej(new Error('no WS data in 20s')), 20_000))]);
    ws.close();
    expect(acks.every(Boolean)).toBe(true);
    const lv = getOrderbookLevels(book!, 1);
    expect(Number(lv.asks[0][0])).toBeGreaterThan(Number(lv.bids[0][0]));
  });

  it('public WS: orderbook.full sync stays uncrossed', async () => {
    const ws = new BybitWebSocket({ channel: 'spot', reconnect: false });
    const sync = new FullOrderbookSync();
    let applied = 0;
    let fetching = false;
    const done = new Promise<void>((resolve, reject) => {
      ws.on('data', (m: any) => {
        const r = sync.onDelta(m);
        if (r === 'applied' && ++applied >= 3) resolve();
        if ((r === 'buffered' || r === 'resync') && !fetching) {
          fetching = true;
          c.getFullOrderbook({ category: 'spot', symbol: 'BTCUSDT' })
            .then((snap) => {
              fetching = false;
              sync.onSnapshot(snap);
            })
            .catch(reject);
        }
      });
    });
    await ws.connect();
    ws.subscribe([orderbookFullTopic('BTCUSDT')]);
    await Promise.race([done, new Promise((_, rej) => setTimeout(() => rej(new Error('full book did not sync in 25s')), 25_000))]);
    ws.close();
    const lv = getOrderbookLevels(sync.book!, 1);
    expect(Number(lv.asks[0][0])).toBeGreaterThan(Number(lv.bids[0][0]));
  });
});
