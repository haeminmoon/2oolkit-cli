import { describe, expect, it } from 'vitest';
import { BinanceConvertClient } from '../convert';
import { BinanceMarginClient } from '../margin';
import { BinanceOptionsClient, optionsStreamTargets } from '../options';
import { BinancePortfolioMarginClient, BinancePortfolioMarginProClient } from '../portfolio-margin';
import { openBinanceStream } from '../stream';

/** Public endpoints only — never authenticated. Run with LIVE=1. */

describe.skipIf(!process.env.LIVE)('binance live (public): options, convert, portfolio margin, margin market data', () => {
  const options = new BinanceOptionsClient();
  let symbol = '';

  it('options: ping, time, exchangeInfo, ticker, depth, mark, index, klines, trades, block trades, open interest, exercise history', async () => {
    expect(await options.ping()).toEqual({});
    const t = (await options.time()) as { serverTime: number };
    expect(Math.abs(t.serverTime - Date.now())).toBeLessThan(60_000);
    const info = (await options.exchangeInfo()) as { optionSymbols: Array<{ symbol: string; underlying: string; expiryDate: number }> };
    expect(info.optionSymbols.length).toBeGreaterThan(10);
    const tickers = (await options.ticker()) as Array<{ symbol: string; volume: string }>;
    // most traded BTC option → has a book and trades
    symbol = tickers.filter((x) => x.symbol.startsWith('BTC-')).sort((a, b) => Number(b.volume) - Number(a.volume))[0].symbol;
    expect(symbol).toMatch(/^BTC-\d{6}-\d+-[CP]$/);
    const one = (await options.ticker({ symbol })) as Array<{ symbol: string }>;
    expect(one[0].symbol).toBe(symbol);
    const depth = (await options.depth({ symbol, limit: 10 })) as { bids: string[][]; asks: string[][] };
    expect(Array.isArray(depth.bids)).toBe(true);
    const mark = (await options.markPrice({ symbol })) as Array<{ symbol: string; markPrice: string; delta: string }>;
    expect(mark[0]).toMatchObject({ symbol });
    expect(Number(mark[0].markPrice)).toBeGreaterThanOrEqual(0);
    expect(Number(((await options.indexPrice({ underlying: 'BTCUSDT' })) as { indexPrice: string }).indexPrice)).toBeGreaterThan(0);
    expect(((await options.klines({ symbol, interval: '1h', limit: 3 })) as unknown[]).length).toBeLessThanOrEqual(3);
    const trades = (await options.trades({ symbol, limit: 5 })) as Array<{ id: unknown; price: string }>;
    expect(Array.isArray(trades)).toBe(true);
    expect(Array.isArray(await options.blockTrades({ limit: 5 }))).toBe(true);
    const [, exp] = symbol.split('-');
    const oi = (await options.openInterest({ underlyingAsset: 'BTC', expiration: exp })) as Array<{ symbol: string; sumOpenInterest: string }>;
    expect(oi.length).toBeGreaterThan(0);
    expect(Array.isArray(await options.exerciseHistory({ underlying: 'BTCUSDT', limit: 3 }))).toBe(true);
  });

  it('options: error envelope → BinanceApiError', async () => {
    await expect(options.depth({ symbol: 'BTC-000000-1-C' })).rejects.toMatchObject({ status: 400 });
  });

  it('options streams: /public (depth) and /market (mark price, index) both deliver', async () => {
    const sym = symbol || 'BTC-261225-85000-C';
    const want = [`${sym.toLowerCase()}@depth10@500ms`, 'btcusdt@optionMarkPrice', '!index@arr'];
    const got = await new Promise<Set<string>>((resolve, reject) => {
      const seen = new Set<string>();
      const sockets = optionsStreamTargets(want).map((t) =>
        openBinanceStream(t.url, {
          onMessage: (m) => {
            seen.add((m as { stream: string }).stream);
            if (seen.size === want.length) {
              sockets.forEach((s) => s.close());
              resolve(seen);
            }
          },
          onError: reject,
        }),
      );
      setTimeout(() => {
        sockets.forEach((s) => s.close());
        resolve(seen);
      }, 20_000);
    });
    expect([...got].sort()).toEqual([...want].sort());
  }, 30_000);

  it('convert: exchange info (public)', async () => {
    const pairs = (await new BinanceConvertClient().exchangeInfo({ fromAsset: 'BTC', toAsset: 'USDT' })) as Array<{ fromAsset: string; toAsset: string; fromIsBase: boolean }>;
    expect(pairs[0]).toMatchObject({ fromAsset: 'BTC', toAsset: 'USDT' });
  });

  it('portfolio margin: ping and the (undocumented) /papi/v1/time used by syncTime', async () => {
    const pm = new BinancePortfolioMarginClient();
    expect(await pm.ping()).toEqual({});
    expect(Math.abs(await pm.syncTime())).toBeLessThan(60_000);
  });

  it('margin / PM Pro MARKET_DATA endpoints exist and demand an API key (-2014 without one; unknown paths 404)', async () => {
    const margin = new BinanceMarginClient();
    const marginKeyed = [
      '/sapi/v1/margin/allPairs', '/sapi/v1/margin/allAssets', '/sapi/v1/margin/crossMarginCollateralRatio', '/sapi/v1/margin/restricted-asset',
      '/sapi/v1/margin/limit-price-pairs', '/sapi/v1/margin/risk-based-liquidation-ratio', '/sapi/v1/margin/leverageBracket', '/sapi/v1/margin/priceIndex',
    ];
    for (const path of marginKeyed) await expect(margin.request('GET', path, {}, 'NONE'), path).rejects.toMatchObject({ code: -2014 });
    const pro = new BinancePortfolioMarginProClient();
    for (const path of ['/sapi/v1/portfolio/collateralRate', '/sapi/v2/portfolio/retail/collateralRate', '/sapi/v1/portfolio/asset-index-price']) {
      await expect(pro.request('GET', path, {}, 'NONE'), path).rejects.toMatchObject({ code: -2014 });
    }
    await expect(margin.request('GET', '/sapi/v1/margin/notAnEndpoint', {}, 'NONE')).rejects.toMatchObject({ status: 404 });
  });
});
