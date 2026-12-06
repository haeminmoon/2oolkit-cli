import { describe, expect, it } from 'vitest';
import { priceIssue } from '../actions';
import { HyperliquidClient } from '../client';
import { HyperliquidWsClient, type HyperliquidWsMessage } from '../ws';

/** Public endpoints only (no keys). HLP vault address is used for address-scoped reads. */
const HLP = '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303';

describe.skipIf(!process.env.LIVE)('hyperliquid live (public)', () => {
  const c = new HyperliquidClient({}, { builder: null });

  it('meta / mids / ticker contexts', async () => {
    const meta = await c.meta();
    expect(meta.universe[0].name).toBe('BTC');
    const mids = await c.allMids();
    expect(Number(mids.BTC)).toBeGreaterThan(0);
    const [, ctxs] = await c.metaAndAssetCtxs();
    expect(ctxs[0]).toHaveProperty('markPx');
  });

  it('resolves perp, HIP-3 and spot assets', async () => {
    expect(await c.resolveAsset('BTC')).toMatchObject({ asset: 0, kind: 'perp' });
    const dexes = await c.perpDexs();
    const dex = dexes.findIndex((d) => d?.name === 'xyz');
    if (dex > 0) {
      const xyz = await c.meta('xyz');
      const info = await c.resolveAsset(xyz.universe[0].name);
      expect(info.asset).toBe(100_000 + dex * 10_000);
    }
    expect(await c.resolveAsset('PURR/USDC')).toMatchObject({ asset: 10000, kind: 'spot' });
    expect(await c.resolveAsset('HYPE/USDC')).toMatchObject({ coin: '@107', asset: 10107 });
  });

  it('computed market prices satisfy the tick rules', async () => {
    for (const coin of ['BTC', 'ETH', 'HYPE/USDC']) {
      const info = await c.resolveAsset(coin);
      expect(priceIssue(await c.marketPrice(info, true), info)).toBeUndefined();
    }
  });

  it('book, trades, candles, funding', async () => {
    const book = (await c.l2Book('ETH', { nSigFigs: 5 })) as { levels: unknown[][] };
    expect(book.levels).toHaveLength(2);
    expect((await c.recentTrades('BTC')).length).toBeGreaterThan(0);
    const candles = await c.candleSnapshot({ coin: 'BTC', interval: '1h', startTime: Date.now() - 5 * 3_600_000 });
    expect(candles.length).toBeGreaterThan(0);
    expect(Array.isArray(await c.fundingHistory({ coin: 'ETH', startTime: Date.now() - 86_400_000 }))).toBe(true);
  });

  it('address-scoped reads (no signature needed)', async () => {
    const state = await c.clearinghouseState(HLP);
    expect(state).toHaveProperty('marginSummary');
    expect(await c.spotClearinghouseState(HLP)).toHaveProperty('balances');
    expect(Array.isArray(await c.frontendOpenOrders(HLP))).toBe(true);
    expect(await c.userRateLimit(HLP)).toHaveProperty('nRequestsCap');
    expect(await c.vaultDetails(HLP)).toHaveProperty('leader');
    expect(Array.isArray(await c.extraAgents(HLP))).toBe(true);
    expect(typeof (await c.maxBuilderFee('0x49f9293df6c85a86dacc2677032a92d86c7bc828', HLP))).toBe('number');
  });

  it('staking, borrow/lend, deployer and auction reads added in the audit', async () => {
    expect(await c.delegatorSummary(HLP)).toHaveProperty('delegated');
    expect(Array.isArray(await c.delegations(HLP))).toBe(true);
    expect(Array.isArray(await c.delegatorHistory(HLP))).toBe(true);
    expect(Array.isArray(await c.delegatorRewards(HLP))).toBe(true);
    expect(await c.borrowLendUserState(HLP)).toBeTypeOf('object');
    const reserves = (await c.allBorrowLendReserveStates()) as Array<[number, Record<string, unknown>]>;
    expect(reserves[0][1]).toHaveProperty('borrowYearlyRate');
    expect(await c.borrowLendReserveState(reserves[0][0])).toHaveProperty('borrowYearlyRate');
    expect(await c.gossipPriorityAuctionStatus()).toBeTypeOf('object');
    expect(await c.spotDeployState(HLP)).toHaveProperty('states');
    // an account without such a state answers null (seen live 2026-12-06); with one, it has the per-dex map
    const star = await c.userStarState(HLP);
    if (star !== null) expect(star).toHaveProperty('dexToState');
  });

  it('websocket compressed channel (fastAssetCtxs) decodes to per-coin contexts', async () => {
    const ws = new HyperliquidWsClient({ reconnect: false });
    const msg = await new Promise<HyperliquidWsMessage>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('no fastAssetCtxs within 20s')), 20_000);
      ws.subscribe({ type: 'fastAssetCtxs' }, (m) => {
        clearTimeout(t);
        resolve(m);
      });
    });
    ws.close();
    expect(msg.channel).toBe('fastAssetCtxs');
    expect((msg.data as Record<string, { markPx?: string }>).BTC?.markPx).toMatch(/^\d/);
  });

  it('websocket trades stream', async () => {
    const ws = new HyperliquidWsClient({ reconnect: false });
    const msg = await new Promise<HyperliquidWsMessage>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('no trade within 20s')), 20_000);
      ws.subscribe({ type: 'trades', coin: 'BTC' }, (m) => {
        clearTimeout(t);
        resolve(m);
      });
    });
    expect(msg.channel).toBe('trades');
    const book = (await ws.postInfo({ type: 'l2Book', coin: 'ETH' })) as { coin: string };
    expect(book.coin).toBe('ETH');
    ws.close();
  });
});
