import { describe, expect, it } from 'vitest';
import { LighterClient } from '../client';
import { hashLighterTxInfo, parseLighterTxInfo } from '../signing';
import { LighterOrderBookState, LighterWsClient } from '../ws';

// Public endpoints only (no keys, no writes). Run with LIVE=1.
describe.skipIf(!process.env.LIVE)('lighter live (public)', () => {
  const c = new LighterClient();

  it('status and system config', async () => {
    expect(await c.getStatus()).toMatchObject({ status: 200 });
    const cfg = (await c.getSystemConfig()) as { liquidity_pool_index: number };
    expect(cfg.liquidity_pool_index).toBe(281474976710654);
  });

  it('resolves ETH and reads book, trades, candles, fundings', async () => {
    const eth = await c.resolveMarket('ETH');
    expect(eth).toMatchObject({ marketId: 0, marketType: 'perp' });
    expect(eth.sizeDecimals).toBeGreaterThan(0);
    const book = (await c.getOrderBookOrders({ marketId: 0, limit: 5 })) as { asks: { price: string }[]; bids: { price: string }[] };
    expect(Number(book.asks[0].price)).toBeGreaterThan(Number(book.bids[0].price));
    const now = Date.now();
    const candles = (await c.getCandles({ marketId: 0, resolution: '1h', startTimestamp: now - 3 * 3_600_000, endTimestamp: now, countBack: 3 })) as { c: unknown[] };
    expect(candles.c.length).toBeGreaterThan(0);
    const f = (await c.getFundings({ marketId: 0, resolution: '1h', startTimestamp: now - 3 * 3_600_000, endTimestamp: now, countBack: 3 })) as { fundings: unknown[] };
    expect(Array.isArray(f.fundings)).toBe(true);
    const usdc = await c.resolveAsset('USDC');
    expect(usdc).toMatchObject({ asset_id: 3, decimals: 6 });
  });

  it('re-hashes a recent client-signed on-chain transaction fetched live', async () => {
    const trades = (await c.getRecentTrades({ marketId: 0, limit: 20 })) as { trades: { tx_hash: string }[] };
    let checked = 0;
    for (const t of trades.trades.filter((x) => !x.tx_hash.startsWith('0000')).slice(0, 5)) {
      const tx = await c.getTxByHash(t.tx_hash);
      if (!tx || ![14, 17, 28].includes(tx.type)) continue;
      expect(hashLighterTxInfo(304, tx.type, parseLighterTxInfo(tx.info))).toBe(tx.hash);
      checked++;
      break;
    }
    expect(checked).toBe(1);
  });

  it('binary options: events, operator markets, fee tiers, Up/Down candles, BO market resolution', async () => {
    const ev = (await c.getEvents({ limit: 2, active: true })) as { events: { event_id: number; creator_account_index: number; order_books?: { market_id: number }[] }[] };
    expect(ev.events.length).toBeGreaterThan(0);
    const op = (await c.getOperatorMarkets({ operatorAccountIndex: ev.events[0].creator_account_index, limit: 2 })) as { slots: { market_slot: number }[] };
    expect(op.slots.every((s) => s.market_slot >= 1000 && s.market_slot <= 2000)).toBe(true);
    const tiers = (await c.getFeeTiers('bo')) as { bo_tiers: unknown[]; staking_tiers: unknown[] };
    expect(tiers.bo_tiers.length).toBeGreaterThan(0);
    const nowSec = Math.floor(Date.now() / 1000);
    const cd = (await c.getUpDownCandles({ symbol: 'btc', duration: '5m', resolution: '30s', startTimestamp: nowSec - 600, endTimestamp: nowSec })) as { candles: { timestamp: number }[] };
    expect(cd.candles.length).toBeGreaterThan(0);
    const marketId = ev.events.flatMap((e) => e.order_books ?? [])[0]?.market_id;
    if (marketId !== undefined) {
      const m = await c.resolveMarket(String(marketId));
      expect(m.marketType).toBe('binary_options');
      expect(m.priceDecimals).toBeGreaterThan(0);
    }
  });

  it('pnl leaderboard and batched partner stats', async () => {
    const lb = (await c.getPnlLeaderboard({ limit: 2, timeWindow: '7d' })) as { entries: unknown[] };
    expect(lb.entries.length).toBe(2);
    const ps = (await c.getPartnerStatsBatch({ accountIndexes: [1, 2] })) as { accounts: { account_index: number }[] };
    expect(ps.accounts.map((a) => a.account_index).sort()).toEqual([1, 2]);
  });

  it('explorer API: blocks, batches, markets, logs, account views, search, stats', async () => {
    const blocks = (await c.getExplorerBlocks()) as { block_height: number }[];
    expect(blocks.length).toBeGreaterThan(0);
    // The newest listed block can 404 for a moment (not indexed yet): look up the oldest one in the list.
    const listed = blocks[blocks.length - 1].block_height;
    const block = (await c.getExplorerBlock(listed)) as { block_number: number };
    expect(block.block_number).toBe(listed);
    const batches = (await c.getExplorerBatches()) as { batch_number: number }[];
    expect(((await c.getExplorerBatch(batches[0].batch_number)) as { batch_number: number }).batch_number).toBe(batches[0].batch_number);
    expect(((await c.getExplorerMarkets()) as unknown[]).length).toBeGreaterThan(0);
    const logs = (await c.getExplorerMarketLogs('eth', { limit: 1 })) as { hash: string }[];
    expect(((await c.getExplorerLog(logs[0].hash)) as { hash: string }).hash).toBe(logs[0].hash);
    // Any account that just traded (taken from that log), so no account id is hard-coded.
    const acct = /"(?:taker_|maker_)?account_index":"?(\d+)/.exec(JSON.stringify(logs[0]))?.[1] ?? '1';
    expect(await c.getExplorerAccountAssets(acct)).toHaveProperty('assets');
    expect(await c.getExplorerAccountPositions(acct)).toHaveProperty('positions');
    expect(Array.isArray(await c.getExplorerAccountLogs(acct, { limit: 1 }))).toBe(true);
    expect(Array.isArray(await c.explorerSearch(acct))).toBe(true);
    expect(await c.getExplorerTxStats()).toHaveProperty('data');
    expect(await c.getExplorerTotal()).toHaveProperty('blocks');
  });

  it('streams a ticker and an order book snapshot over WebSocket', async () => {
    const msgs: Record<string, unknown>[] = [];
    const book = new LighterOrderBookState();
    await new Promise<void>((resolve, reject) => {
      const ws = new LighterWsClient({
        url: c.wsUrl,
        reconnect: false,
        onMessage: (m) => {
          msgs.push(m);
          if (String(m.type).endsWith('order_book')) book.apply(m);
          const types = new Set(msgs.map((x) => String(x.type).split('/')[1]));
          if (types.has('ticker') && book.nonce > 0) {
            ws.close();
            resolve();
          }
        },
        onError: (e) => reject(new Error(e.message)),
      });
      ws.subscribe({ channel: 'ticker/0' });
      ws.subscribe({ channel: 'order_book/0' });
      ws.connect().catch(reject);
      setTimeout(() => reject(new Error('no WS data within 20s')), 20_000).unref();
    });
    const top = book.snapshot(1);
    expect(Number(top.asks[0].price)).toBeGreaterThan(Number(top.bids[0].price));
  });

  it('streams binary-options stats and Up/Down candles over WebSocket', async () => {
    const seen = new Set<string>();
    await new Promise<void>((resolve, reject) => {
      const ws = new LighterWsClient({
        url: c.wsUrl,
        reconnect: false,
        onMessage: (m) => {
          seen.add(String(m.type));
          if (seen.has('subscribed/bo_market_stats') && seen.has('subscribed/up_down_candle')) {
            ws.close();
            resolve();
          }
        },
        onError: (e) => reject(new Error(e.message)),
      });
      ws.subscribe({ channel: 'bo_market_stats/all' });
      ws.subscribe({ channel: 'up_down_candle/btc/5m/30s' });
      ws.connect().catch(reject);
      setTimeout(() => reject(new Error(`no BO WS snapshots within 20s (${[...seen].join(',')})`)), 20_000).unref();
    });
  });
});
