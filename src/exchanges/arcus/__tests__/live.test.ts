import { describe, expect, it } from 'vitest';
import { ArcusClient } from '../client';
import type { GetMarketsResponse } from '../types';
import type { WsChannel } from '../constants';
import { ArcusWsClient, candlesChannelId, type ArcusWsSubscribeOptions } from '../ws';

/**
 * Public endpoints only (no credentials, nothing signed). Account-scoped reads are public by address but
 * require a whitelisted (trading-enabled) address, so the leaderboard's top address is used.
 */
describe.skipIf(!process.env.LIVE)('arcus live (public)', () => {
  const client = new ArcusClient();

  it('health, time and service info', async () => {
    expect((await client.getHealth()).status).toBe('ok');
    const t = await client.getServerTime();
    expect(t.timeNs).toMatch(/^\d{19}$/);
    expect(Math.abs(Number(BigInt(t.timeNs) / 1_000_000n) - Date.now())).toBeLessThan(120_000);
    expect(await client.getServiceInfo()).toHaveProperty('status');
  });

  it('markets and per-market data', async () => {
    const res = (await client.getMarkets()) as GetMarketsResponse;
    const btc = res.markets.find((m) => m.marketDisplayName === 'BTC-USD');
    expect(btc?.marketId).toBe(1);
    expect(btc?.tickSize).toMatch(/^\d/);
    expect((await client.resolveMarket('btc-usd')).marketId).toBe(1);
    expect((await client.resolveMarket(1)).marketDisplayName).toBe('BTC-USD');
    const bbo = await client.getBbo('BTC-USD');
    expect(Number(bbo.bestBid?.price)).toBeGreaterThan(0);
    const book = (await client.getOrderbook({ market: 'BTC-USD', nLevels: 5 })) as { bids: unknown[]; asks: unknown[] };
    expect(book.bids.length).toBeGreaterThan(0);
    const candles = (await client.getCandles({ market: 'BTC-USD', timeframe: '1h', countback: 3 })) as { candles: unknown[] };
    expect(candles.candles.length).toBeGreaterThan(0);
    const trades = (await client.getTrades({ market: 'BTC-USD', limit: 3 })) as { trades: unknown[] };
    expect(Array.isArray(trades.trades)).toBe(true);
    const funding = (await client.getFundingRates({ market: 'BTC-USD', limit: 2 })) as { fundingRates: unknown[] };
    expect(Array.isArray(funding.fundingRates)).toBe(true);
    expect(await client.getMids('BTC-USD')).toHaveProperty('mids');
    expect(await client.getPrices('BTC-USD')).toBeTypeOf('object');
  });

  it('fees, spot assets, lending, corporate actions, commission rates', async () => {
    expect(await client.getFeeTiers()).toHaveProperty('tiers');
    expect(await client.getMarketFeeSchedules('BTC-USD')).toBeTypeOf('object');
    expect(await client.getSpotAssets()).toHaveProperty('spotAssets');
    expect(await client.getLendingAttributes()).toBeTypeOf('object');
    expect(await client.getCorporateActions({ limit: 5 })).toHaveProperty('corporateActions');
    expect(await client.getCommissionRates()).toBeTypeOf('object');
  });

  it('protective market price stays within mark ±9%', async () => {
    const info = await client.getMarket('ETH-USD');
    const price = Number(await client.marketOrderPrice('ETH-USD', 'BUY', 1));
    expect(price).toBeGreaterThan(Number(info.markPrice) * 0.95);
    expect(price).toBeLessThanOrEqual(Number(info.markPrice) * 1.09);
  });

  it('account-scoped public reads for a whitelisted address', async () => {
    const lb = (await client.getLeaderboard({ limit: 1 })) as { entries: Array<{ address: string }> };
    const address = lb.entries[0].address;
    const acct = (await client.getAccount({ address })) as { address: string };
    expect(acct.address).toBe(address);
    expect(await client.getPositions({ address })).toHaveProperty('positions');
    expect(await client.getLeverages({ address, market: 'BTC-USD' })).toHaveProperty('leverages');
    expect(await client.getRateLimit({ address })).toHaveProperty('order');
    expect(await client.getOpenOrders({ address, limit: 2 })).toHaveProperty('orders');
    expect(await client.getOrderHistory({ address, limit: 2 })).toHaveProperty('orders');
    expect(await client.getFills({ address, limit: 2 })).toHaveProperty('fills');
    expect(await client.getFundingPayments({ address, limit: 2 })).toHaveProperty('fundingPayments');
    expect(await client.getAccountStats({ address, include: ['feeTier'] })).toHaveProperty('address');
    expect(await client.getApiKeys({ address })).toHaveProperty('apiKeys');
    const ref = await client.getMyReferrer(address);
    expect(ref === null || typeof ref === 'object').toBe(true);
    expect(await client.checkReferralCodeAvailable('2OOLKIT')).toHaveProperty('available');
    expect(await client.getAffiliateLeaderboard(2)).toBeTypeOf('object');
    expect(await client.getPortfolio({ address })).toHaveProperty('address');
    expect(await client.getAccountTransferUpdates({ address, limit: 2 })).toHaveProperty('accountTransferUpdates');
    expect(await client.getInterestPayments({ address, limit: 2 })).toBeTypeOf('object');
    expect(await client.getSpotPositions({ address })).toBeTypeOf('object');
    expect(await client.getSpotFills({ address, limit: 2 })).toBeTypeOf('object');
    const open = (await client.getOpenOrders({ address, limit: 1 })) as { orders: Array<{ orderId: string }> };
    if (open.orders[0]) expect(await client.getOrder(open.orders[0].orderId, { address })).toHaveProperty('orderId', open.orders[0].orderId);
    const fills = (await client.getFills({ address, limit: 1 })) as { fills: Array<{ tradeId: string }> };
    if (fills.fills[0]) expect(await client.getFill(String(fills.fills[0].tradeId), { address })).toHaveProperty('tradeId');
  });

  it('single trade and per-market corporate actions', async () => {
    const trades = (await client.getTrades({ market: 'BTC-USD', limit: 1 })) as { trades: Array<{ tradeId: string }> };
    if (trades.trades[0]) expect(await client.getTrade(String(trades.trades[0].tradeId), 'BTC-USD')).toBeTypeOf('object');
    expect(await client.getMarketCorporateActions('SPY-USD')).toBeTypeOf('object');
  });

  it('WebSocket: bbo subscription snapshot and a get RPC', async () => {
    const ws = new ArcusWsClient();
    await ws.connect();
    try {
      const frame = new Promise<Record<string, unknown>>((resolve) => {
        ws.onMessage = (msg) => {
          if (msg.channel === 'bbo') resolve(msg);
        };
      });
      ws.subscribe('bbo', 'BTC-USD');
      const first = await frame;
      expect(['subscribed', 'channel_data']).toContain(first.type);
      const res = await ws.get<{ mids: Record<string, string> }>('mids', { market: 'BTC-USD' });
      expect(res.status).toBe(200);
      expect(res.result?.mids['BTC-USD']).toBeTruthy();
    } finally {
      ws.close();
    }
  });

  it('WebSocket: every channel accepts its documented subscribe message (subscribed / data, no error frame)', async () => {
    const lb = (await client.getLeaderboard({ limit: 1 })) as { entries: Array<{ address: string }> };
    const address = lb.entries[0].address.toLowerCase();
    const subs: Array<[WsChannel, string | undefined, ArcusWsSubscribeOptions?]> = [
      ['l2Orderbook', 'BTC-USD', { nLevels: 5, sigFigs: 5, roundStep: 2 }],
      ['l2OrderbookUpdates', 'BTC-USD', { nLevels: 5 }],
      ['trades', 'BTC-USD'],
      ['markets', undefined],
      ['oraclePrices', 'BTC-USD', { throttleMs: 250 }],
      ['bbo', 'ETH-USD', { throttleMs: 100 }],
      ['exchangeAttributeUpdates', undefined],
      ['marketAttributes', undefined, { snapshot: false }],
      ['marketUpdates', undefined],
      ['predictedFunding', 'BTC-USD'],
      ['lendingRates', undefined],
      ['candles', candlesChannelId('BTC-USD', '1m')],
      ['account', address, { accountIndex: 0 }],
      ['positions', address, { market: 'BTC-USD' }],
      ['spotPositions', address],
      ['orders', address, { nRecentClosed: 1 }],
      ['userFills', address, { nFills: 1 }],
      ['spotFills', address],
      ['funding', address],
      ['accountAttributeUpdates', address],
      ['accountTransferUpdates', address],
      ['settleLoanResults', address],
    ];
    const ws = new ArcusWsClient();
    await ws.connect();
    const acked = new Set<string>();
    const errors: unknown[] = [];
    ws.onMessage = (msg) => {
      if (msg.type === 'error') errors.push(msg);
      if ((msg.type === 'subscribed' || msg.type === 'degraded') && typeof msg.channel === 'string') acked.add(msg.channel);
    };
    try {
      for (const [channel, id, options] of subs) ws.subscribe(channel, id, options);
      const deadline = Date.now() + 15_000;
      while (acked.size < subs.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
      expect(errors).toEqual([]);
      expect([...acked].sort()).toEqual(subs.map(([c]) => c).sort());
      for (const type of ['spotAssets', 'markets', 'prices'] as const) {
        const res = await ws.get(type);
        expect(res.status, type).toBe(200);
      }
      const acct = await ws.get('ratelimit', { address, accountIndex: 0 });
      expect(acct.status).toBe(200);
    } finally {
      ws.close();
    }
  }, 30_000);
});
