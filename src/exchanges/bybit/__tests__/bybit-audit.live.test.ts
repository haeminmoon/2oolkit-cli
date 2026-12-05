import { describe, expect, it } from 'vitest';
import { BybitClient } from '../client';
import { applyOrderbookPush, orderbookTopic, tickerTopic } from '../helpers';
import type { BybitLocalOrderbook } from '../types';
import { BybitWebSocket, isWsSubscribeAck } from '../ws';

/** Public endpoints added or extended by the docs audit (options, new market endpoints). Mainnet, LIVE=1. */
describe.skipIf(!process.env.LIVE)('bybit live (public, audit additions)', () => {
  const c = new BybitClient();
  let optionSymbol = '';

  it('option instruments, ticker, orderbook, recent trades (no symbol), mark kline', async () => {
    const inst = await c.getInstrumentsInfo({ category: 'option', baseCoin: 'BTC', limit: 5 });
    expect(inst.list.length).toBeGreaterThan(0);
    optionSymbol = inst.list[0].symbol;
    expect(optionSymbol).toMatch(/^BTC-\d{1,2}[A-Z]{3}\d{2}-\d+-[CP]/);
    const tick = await c.getTickers({ category: 'option', symbol: optionSymbol });
    expect(tick.list[0].symbol).toBe(optionSymbol);
    expect(tick.list[0]).toHaveProperty('markIv');
    const byCoin = await c.getTickers({ category: 'option', baseCoin: 'BTC' });
    expect(byCoin.list.length).toBeGreaterThan(1);
    const ob = await c.getOrderbook({ category: 'option', symbol: optionSymbol, limit: 5 });
    expect(ob.s).toBe(optionSymbol);
    const trades = await c.getRecentTrades({ category: 'option', baseCoin: 'BTC', limit: 3 });
    expect(trades.list.every((t) => t.symbol.startsWith('BTC-'))).toBe(true);
    const mk = await c.getMarkPriceKline({ category: 'option', symbol: optionSymbol, interval: '60', limit: 2 });
    expect(mk.list.length).toBeGreaterThan(0);
    const del = await c.getDeliveryPrice({ category: 'option', baseCoin: 'BTC', limit: 1 });
    expect(Array.isArray(del.list)).toBe(true);
  });

  it('options market data: historical volatility, new delivery price, base coins, corporate actions, instrument summary', async () => {
    // quoteCoin defaults to USD, which returns [] now that options are USDT-quoted (live 2026-12-05)
    const iv = await c.getHistoricalVolatility({ baseCoin: 'BTC', quoteCoin: 'USDT', period: 7 });
    expect(iv.length).toBeGreaterThan(0);
    expect(Number(iv[0].value)).toBeGreaterThan(0);
    const nd = await c.getNewDeliveryPrice({ baseCoin: 'BTC' });
    expect(nd.category).toBe('option');
    expect(nd.list.length).toBeGreaterThan(0);
    const bases = (await c.getOptionBaseCoins({ underlyingType: '0' })) as { list: { baseCoin: string; underlyingType: number }[] };
    expect(bases.list.some((b) => b.baseCoin === 'BTC')).toBe(true);
    expect(bases.list.every((b) => b.underlyingType === 0)).toBe(true);
    const ca = await c.getCorporateActions({ category: 'option', limit: 5 });
    expect(Array.isArray(ca.list)).toBe(true);
    const sumLin = await c.getInstrumentSummary({ category: 'linear', symbol: 'BTCUSDT' });
    expect(sumLin.list[0]).toBeTruthy();
    const sumOpt = await c.getInstrumentSummary({ category: 'option', limit: 2 });
    expect(Array.isArray(sumOpt.list)).toBe(true);
  });

  it('other public reads not covered elsewhere: RPI orderbook, spot margin VIP data, long/short ratio 1d', async () => {
    const rpi = (await c.getRpiOrderbook({ category: 'linear', symbol: 'BTCUSDT', limit: 5 })) as { s: string };
    expect(rpi.s).toBe('BTCUSDT');
    expect(await c.getSpotMarginVipData({ vipLevel: 'No VIP', currency: 'BTC' })).toHaveProperty('vipCoinList');
    // the endpoint page lists 1d; the enum page's 4d returns an empty list (live 2026-12-05)
    const day = await c.getLongShortRatio({ category: 'linear', symbol: 'BTCUSDT', period: '1d', limit: 1 });
    expect(day.list).toHaveLength(1);
  });

  it('option public WS: orderbook.25 snapshot and ticker snapshot', async () => {
    expect(optionSymbol).not.toBe('');
    const ws = new BybitWebSocket({ channel: 'option', reconnect: false });
    const acks: boolean[] = [];
    let book: BybitLocalOrderbook | undefined;
    let ticker = false;
    // the option channel acks with {type:'COMMAND_RESP', success, data:{successTopics, failTopics}} and may push
    // data before the ack (live 2026-12-05), so wait for both
    const done = new Promise<void>((resolve) => {
      const check = () => book && ticker && acks.length > 0 && resolve();
      ws.on('message', (m) => {
        const a = isWsSubscribeAck(m);
        if (a !== null) acks.push(a);
        check();
      });
      ws.on('data', (m: any) => {
        if (m.topic.startsWith('orderbook.')) book = applyOrderbookPush(book, m);
        if (m.topic.startsWith('tickers.')) ticker = true;
        check();
      });
    });
    await ws.connect();
    ws.subscribe([orderbookTopic(optionSymbol, 25), tickerTopic(optionSymbol)]);
    await Promise.race([done, new Promise((_, rej) => setTimeout(() => rej(new Error('no option WS data in 20s')), 20_000))]);
    ws.close();
    expect(acks.length).toBeGreaterThan(0);
    expect(acks.every(Boolean)).toBe(true);
    expect(book!.u).toBeGreaterThan(0);
  });
});
