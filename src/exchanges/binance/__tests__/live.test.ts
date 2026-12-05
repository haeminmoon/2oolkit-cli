import { describe, expect, it } from 'vitest';
import { BinanceCoinmClient } from '../coinm';
import { BinanceFuturesClient } from '../futures';
import { BinanceSpotClient } from '../spot';
import { openMarketStreams } from '../stream';
import { BinanceWalletClient } from '../wallet';
import { BinanceCoinmWsApi, BinanceFuturesWsApi, BinanceSpotWsApi } from '../wsapi';

/** Public endpoints only — never authenticated. Run with LIVE=1. */

function firstMessages(
  product: 'spot' | 'futures' | 'coinm',
  streams: string[],
  want: number,
  timeoutMs = 20_000,
  opts: { timeUnit?: 'MICROSECOND' } = {},
  done: (got: Array<{ stream: string; data: unknown }>) => boolean = (got) => got.length >= want,
): Promise<Array<{ stream: string; data: unknown }>> {
  return new Promise((resolve, reject) => {
    const got: Array<{ stream: string; data: unknown }> = [];
    const sockets = openMarketStreams(product, streams, {
      onMessage: (m) => {
        got.push(m as { stream: string; data: unknown });
        if (got.length >= want && done(got)) {
          sockets.forEach((s) => s.close());
          resolve(got);
        }
      },
      onError: (e) => reject(e),
    }, 'prod', opts);
    setTimeout(() => {
      sockets.forEach((s) => s.close());
      reject(new Error(`timeout: got ${got.length}/${want} messages from ${streams.join(',')}`));
    }, timeoutMs);
  });
}

describe.skipIf(!process.env.LIVE)('binance live (public)', () => {
  const spot = new BinanceSpotClient();
  const um = new BinanceFuturesClient();
  const cm = new BinanceCoinmClient();

  it('spot: time, exchangeInfo, depth, klines, tickers, avgPrice, agg trades', async () => {
    const t = await spot.time();
    expect(Math.abs(t.serverTime - Date.now())).toBeLessThan(60_000);
    const info = (await spot.exchangeInfo({ symbols: ['BTCUSDT', 'ETHUSDT'] })) as { symbols: Array<{ symbol: string }> };
    expect(info.symbols.map((s) => s.symbol).sort()).toEqual(['BTCUSDT', 'ETHUSDT']);
    const depth = (await spot.depth({ symbol: 'BTCUSDT', limit: 5 })) as { bids: string[][] };
    expect(depth.bids).toHaveLength(5);
    const kl = (await spot.klines({ symbol: 'BTCUSDT', interval: '1h', limit: 3 })) as unknown[][];
    expect(kl).toHaveLength(3);
    const prices = (await spot.tickerPrice({ symbols: ['BTCUSDT', 'ETHUSDT'] })) as Array<{ price: string }>;
    expect(prices).toHaveLength(2);
    const rolling = (await spot.ticker({ symbol: 'BTCUSDT', windowSize: '4h', type: 'MINI' })) as { symbol: string };
    expect(rolling.symbol).toBe('BTCUSDT');
    expect(((await spot.avgPrice({ symbol: 'BTCUSDT' })) as { price: string }).price).toMatch(/^\d/);
    expect(((await spot.aggTrades({ symbol: 'BTCUSDT', limit: 2 })) as unknown[]).length).toBe(2);
  });

  it('spot: error envelope maps to BinanceApiError', async () => {
    await expect(spot.depth({ symbol: 'NOTASYMBOL' })).rejects.toMatchObject({ code: -1121, status: 400 });
  });

  it('usds-m: mark price, funding, OI, ratios, basis, klines, constituents', async () => {
    const mp = (await um.markPrice({ symbol: 'BTCUSDT' })) as { markPrice: string; lastFundingRate: string };
    expect(Number(mp.markPrice)).toBeGreaterThan(0);
    expect(((await um.fundingRate({ symbol: 'BTCUSDT', limit: 3 })) as unknown[]).length).toBe(3);
    expect(((await um.openInterest({ symbol: 'BTCUSDT' })) as { openInterest: string }).openInterest).toMatch(/^\d/);
    expect(((await um.openInterestHist({ symbol: 'BTCUSDT', period: '1h', limit: 2 })) as unknown[]).length).toBe(2);
    expect(((await um.globalLongShortAccountRatio({ symbol: 'BTCUSDT', period: '1h', limit: 2 })) as unknown[]).length).toBe(2);
    expect(((await um.topLongShortPositionRatio({ symbol: 'BTCUSDT', period: '1h', limit: 2 })) as unknown[]).length).toBe(2);
    expect(((await um.takerBuySellVolume({ symbol: 'BTCUSDT', period: '1h', limit: 2 })) as unknown[]).length).toBe(2);
    expect(((await um.basis({ pair: 'BTCUSDT', contractType: 'PERPETUAL', period: '1h', limit: 2 })) as unknown[]).length).toBe(2);
    expect(((await um.continuousKlines({ pair: 'BTCUSDT', contractType: 'PERPETUAL', interval: '1h', limit: 2 })) as unknown[]).length).toBe(2);
    expect(((await um.premiumIndexKlines({ symbol: 'BTCUSDT', interval: '1h', limit: 2 })) as unknown[]).length).toBe(2);
    expect(((await um.constituents({ symbol: 'BTCUSDT' })) as { symbol: string }).symbol).toBe('BTCUSDT');
    expect(Array.isArray(await um.fundingInfo())).toBe(true);
    expect(((await um.tickerPrice({ symbol: 'BTCUSDT' })) as { price: string }).price).toMatch(/^\d/);
  });

  it('coin-m: exchangeInfo, premiumIndex by pair, tickers, OI hist by pair', async () => {
    const info = (await cm.exchangeInfo()) as { symbols: Array<{ symbol: string }> };
    expect(info.symbols.some((s) => s.symbol === 'BTCUSD_PERP')).toBe(true);
    const prem = (await cm.markPrice({ pair: 'BTCUSD' })) as Array<{ symbol: string }>;
    expect(prem.some((p) => p.symbol === 'BTCUSD_PERP')).toBe(true);
    expect(((await cm.ticker24hr({ symbol: 'BTCUSD_PERP' })) as Array<{ symbol: string }>)[0].symbol).toBe('BTCUSD_PERP');
    expect(((await cm.openInterestHist({ pair: 'BTCUSD', period: '1h', limit: 2 })) as unknown[]).length).toBe(2);
    expect(((await cm.takerBuySellVolume({ pair: 'BTCUSD', contractType: 'ALL', period: '1h', limit: 2 })) as unknown[]).length).toBe(2);
  });

  it('wallet: system status', async () => {
    expect(await new BinanceWalletClient().systemStatus()).toHaveProperty('status');
  });

  it('streams: spot trade, USDⓈ-M markPrice (/market) + depth (/public), COIN-M markPrice', async () => {
    const s = await firstMessages('spot', ['btcusdt@bookTicker'], 1);
    expect(s[0].stream).toBe('btcusdt@bookTicker');
    // depth5@100ms arrives ~10×/s and markPrice@1s once a second: collect until both routes have delivered
    const f = await firstMessages('futures', ['btcusdt@markPrice@1s', 'btcusdt@depth5@100ms'], 2, 20_000, {}, (got) => new Set(got.map((m) => m.stream)).size === 2);
    expect(new Set(f.map((m) => m.stream))).toEqual(new Set(['btcusdt@markPrice@1s', 'btcusdt@depth5@100ms']));
    const c = await firstMessages('coinm', ['btcusd_perp@markPrice@1s'], 1);
    expect(c[0].stream).toBe('btcusd_perp@markPrice@1s');
  });

  it('streams: spot timeUnit=MICROSECOND gives µs event times; USDⓈ-M tradingSession on /market', async () => {
    const s = await firstMessages('spot', ['btcusdt@trade'], 1, 20_000, { timeUnit: 'MICROSECOND' });
    expect(String((s[0].data as { E: number }).E)).toMatch(/^\d{16}$/);
    const t = await firstMessages('futures', ['tradingSession'], 1);
    expect(t[0].stream).toBe('tradingSession');
  });

  it('WebSocket API (public methods): spot time/depth/ticker.price, USDⓈ-M depth/ticker.book, COIN-M session.status', async () => {
    const spot = new BinanceSpotWsApi();
    try {
      const t = await spot.time();
      expect(Math.abs(t.serverTime - Date.now())).toBeLessThan(60_000);
      expect(((await spot.depth({ symbol: 'BTCUSDT', limit: 5 })) as { bids: unknown[] }).bids).toHaveLength(5);
      expect(((await spot.tickerPrice({ symbols: ['BTCUSDT', 'ETHUSDT'] })) as unknown[]).length).toBe(2);
      expect(spot.lastRateLimits).toBeDefined();
      await expect(spot.depth({ symbol: 'NOTASYMBOL' })).rejects.toMatchObject({ code: -1121, status: 400 });
    } finally {
      spot.close();
    }
    const um = new BinanceFuturesWsApi();
    try {
      expect(((await um.depth({ symbol: 'BTCUSDT', limit: 5 })) as { bids: unknown[] }).bids).toHaveLength(5);
      expect(((await um.tickerBook({ symbol: 'BTCUSDT' })) as { symbol: string }).symbol).toBe('BTCUSDT');
    } finally {
      um.close();
    }
    const cm = new BinanceCoinmWsApi();
    try {
      expect(await cm.sessionStatus()).toMatchObject({ apiKey: null });
    } finally {
      cm.close();
    }
  });

  it('WebSocket API testnet hosts answer (spot testnet, futures testnet.binancefuture.com)', async () => {
    const spot = new BinanceSpotWsApi({}, { env: 'testnet' });
    const um = new BinanceFuturesWsApi({}, { env: 'testnet' });
    try {
      expect(await spot.time()).toHaveProperty('serverTime');
      expect(((await um.tickerPrice({ symbol: 'BTCUSDT' })) as { symbol: string }).symbol).toBe('BTCUSDT');
    } finally {
      spot.close();
      um.close();
    }
  });
});
