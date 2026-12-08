import { describe, expect, it } from 'vitest';
import { ExchangeError } from '../../../core/errors';
import { buildGrvtOrder, checkOrderLimits } from '../builders';
import { GrvtClient } from '../client';
import { INSTRUMENT_HASH_FALLBACK } from '../constants';
import type { GrvtFeedMessage, GrvtSubscribeResult } from '../ws';

/** Public endpoints only (LIVE=1). Never authenticated. */
describe.skipIf(!process.env.LIVE)('grvt live (public)', () => {
  const client = new GrvtClient();

  it('instrument metadata used for signing', async () => {
    const inst = await client.getInstrument('BTC_USDT_Perp');
    expect(inst.instrument).toBe('BTC_USDT_Perp');
    expect(inst.instrument_hash).toBe('0x030501');
    expect(inst.base_decimals).toBe(9);
    expect(inst.quote_decimals).toBe(6);
    expect(Number(inst.tick_size)).toBeGreaterThan(0);
  });

  it('the built-in instrument-hash fallback table matches the live hashes', async () => {
    const perps = await client.getAllInstruments({ kinds: ['PERPETUAL'] });
    const live = new Map(perps.map((i) => [i.instrument, i.instrument_hash]));
    for (const [name, hash] of Object.entries(INSTRUMENT_HASH_FALLBACK)) {
      if (live.has(name)) expect(live.get(name), name).toBe(hash);
    }
  });

  it('currencies (transfer / withdrawal signing metadata)', async () => {
    const list = await client.getCurrencies();
    const usdt = list.find((c) => c.symbol === 'USDT');
    expect(usdt).toMatchObject({ id: 3, balance_decimals: 6 });
  });

  it('ticker, mini ticker, order book, trades', async () => {
    const t = await client.getTicker('BTC_USDT_Perp');
    expect(Number(t.mark_price)).toBeGreaterThan(0);
    const mini = await client.getMiniTicker('ETH_USDT_Perp');
    expect(mini.instrument).toBe('ETH_USDT_Perp');
    const book = await client.getOrderbook('BTC_USDT_Perp', 10);
    expect(book.bids.length).toBeGreaterThan(0);
    const trades = await client.getTrades('BTC_USDT_Perp', 5);
    expect(trades.length).toBeGreaterThan(0);
  });

  it('paginated candles, funding history and trade history keep `next`', async () => {
    const k = await client.getCandles({ instrument: 'BTC_USDT_Perp', interval: '1h', limit: 3 });
    expect(k.result).toHaveLength(3);
    expect(typeof k.next).toBe('string');
    const page2 = await client.getCandles({ instrument: 'BTC_USDT_Perp', interval: '1h', limit: 3, cursor: k.next });
    expect(page2.result[0].open_time).not.toBe(k.result[0].open_time);
    const f = await client.getFundingRate({ instrument: 'BTC_USDT_Perp', limit: 2 });
    expect(f.result.length).toBeGreaterThan(0);
    const th = await client.getTradeHistory({ instrument: 'BTC_USDT_Perp', limit: 2 });
    expect(Array.isArray(th.result)).toBe(true);
  });

  it('filtered instruments (spot swaps), margin rules, server time', async () => {
    const spot = await client.getInstruments({ kind: ['spot'], limit: 5 });
    expect(spot.every((i) => i.kind === 'SPOT_SWAP')).toBe(true);
    const rules = await client.getMarginRules('BTC_USDT_Perp');
    expect(rules).toBeTruthy();
    const t = await client.getServerTime();
    expect(Math.abs(Number(t.server_time) - Date.now())).toBeLessThan(60_000);
  });

  it('WebSocket v1.mini.s delivers a feed message', async () => {
    const ws = await client.openStream('market-data');
    try {
      const msg = await new Promise<GrvtFeedMessage>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no message in 15s')), 15_000);
        ws.onMessage((m) => {
          clearTimeout(timer);
          resolve(m);
        });
        ws.subscribe('v1.mini.s', ['BTC_USDT_Perp@500']).catch(reject);
      });
      expect(msg.stream).toBe('v1.mini.s');
      expect((msg.feed as { instrument: string }).instrument).toBe('BTC_USDT_Perp');
    } finally {
      ws.close();
    }
  });

  it('unknown instrument → ExchangeError', async () => {
    await expect(client.getInstrument('NOPE_USDT_Perp')).rejects.toThrow(/grvt/);
  });

  it('trade without an explicit limit returns trades (limit 500 sent); rate-limit headers are read', async () => {
    const trades = await client.getTrades('BTC_USDT_Perp');
    expect(trades.length).toBeGreaterThan(0);
    expect(client.lastRateLimit?.limit).toBeGreaterThan(0);
  });

  it('array-typed filters must be lists: a scalar `base` is rejected with 1003, a list works', async () => {
    const err = await client.request('/full/v1/instruments', { kind: ['PERPETUAL'], base: 'BTC', limit: 2 }).catch((e) => e);
    expect(err).toBeInstanceOf(ExchangeError);
    expect((err as ExchangeError).code).toBe(1003);
    const ok = await client.getInstruments({ kind: ['perp'], base: ['BTC'], limit: 5 });
    expect(ok.every((i) => i.base === 'BTC')).toBe(true);
  });

  it('stable funding perps, SFP schedule, supported assets, collateral info', async () => {
    const sfp = await client.getAllInstruments({ kinds: ['STABLE_PERP'] });
    expect(sfp.length).toBeGreaterThan(0);
    expect(sfp.every((i) => i.instrument.endsWith('_SFP') && i.kind === 'STABLE_PERP')).toBe(true);
    expect(await client.getSfpTradingSchedule()).toBeTruthy();
    expect(await client.getSupportedAssets()).toBeTruthy();
    expect(await client.getAllCollateralAssetInfo()).toBeTruthy();
  });

  it('pre-send checks run against live instrument limits', async () => {
    const meta = await client.getInstrumentMeta('BTC_USDT_Perp');
    expect(meta).toMatchObject({ tick_size: '0.1', min_size: '0.001' });
    const ctx = { subAccountId: '1', broker: '' };
    const off = buildGrvtOrder({ instrument: 'BTC_USDT_Perp', side: 'buy', size: '0.01', price: '60000.03' }, ctx);
    expect(checkOrderLimits(off, { BTC_USDT_Perp: meta })?.server_code).toBe(2064);
    const ok = buildGrvtOrder({ instrument: 'BTC_USDT_Perp', side: 'buy', size: '0.01', price: '60000.1' }, ctx);
    expect(checkOrderLimits(ok, { BTC_USDT_Perp: meta })).toBeUndefined();
  });

  it('WebSocket v1.book.d with use_global_sequence_number: snapshot (sequence 0) then chained updates', async () => {
    const ws = await client.openStream('market-data');
    try {
      const frames: GrvtFeedMessage[] = [];
      let ack: GrvtSubscribeResult | undefined;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('fewer than 2 frames in 20s')), 20_000);
        ws.onMessage((m) => {
          frames.push(m);
          if (frames.length >= 2) {
            clearTimeout(timer);
            resolve();
          }
        });
        ws.subscribe('v1.book.d', ['BTC_USDT_Perp@500'])
          .then((a) => (ack = a))
          .catch(reject);
      });
      expect(ack?.subs).toEqual(['BTC_USDT_Perp@500']);
      expect(ack?.latest_sequence_number).toHaveLength(1);
      expect(frames[0].sequence_number).toBe('0');
      expect(BigInt(frames[1].sequence_number)).toBeGreaterThan(0n);
    } finally {
      ws.close();
    }
  });
});
