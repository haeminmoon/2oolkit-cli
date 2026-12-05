import { describe, expect, it } from 'vitest';
import { BybitApiError, BybitClient } from '../client';
import { applyEventOrderbookPush, eventOrderbookTopic, eventPublicTradeTopic, getEventOrderbookLevels, type EventOrderbookPush } from '../event';
import { RFQ_PUBLIC_TRADES_TOPIC } from '../rfq';
import { BybitWebSocket, isWsSubscribeAck, type BybitWsChannel } from '../ws';

/** First frame matching `pick` after subscribing (or throws after `ms`). */
async function firstFrame(channel: BybitWsChannel, topic: string, pick: (m: any) => boolean, ms = 15_000): Promise<any> {
  const ws = new BybitWebSocket({ channel, reconnect: false });
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no frame on ${channel} ${topic}`)), ms);
      ws.on('message', (m) => {
        if (pick(m)) {
          clearTimeout(timer);
          resolve(m);
        }
      });
      ws.connect()
        .then(() => ws.subscribe([topic]))
        .catch(reject);
    });
  } finally {
    ws.close();
  }
}

/** Public endpoints and streams only (mainnet). Run with LIVE=1. RFQ REST is entirely signed. */
describe.skipIf(!process.env.LIVE)('bybit rfq / event live (public)', () => {
  const c = new BybitClient();
  let tradingSymbol = '';

  it('event instruments-info: pagination and filters', async () => {
    const page = await c.event.getInstrumentsInfo({ status: 'Trading', limit: 2 });
    expect(page.list.length).toBeGreaterThan(0);
    expect(page.list.length).toBeLessThanOrEqual(2);
    const row = page.list[0] as Record<string, any>;
    expect(['Up_Down', 'Target', 'Range']).toContain(row.eventContractType);
    expect(row.status).toBe('Trading');
    expect(row.lotSizeFilter.quoteMaxValidMs).toBeGreaterThan(0);
    tradingSymbol = String(row.symbol);
    if (page.nextPageCursor) {
      const next = await c.event.getInstrumentsInfo({ status: 'Trading', limit: 2, cursor: page.nextPageCursor });
      expect((next.list[0] as any)?.symbol).not.toBe(tradingSymbol);
    }
    const one = await c.event.getInstrumentsInfo({ symbol: tradingSymbol });
    expect((one.list[0] as any).symbol).toBe(tradingSymbol);
  });

  it('event orderbook: [payoutRatio, orderValue] levels', async () => {
    const ob = await c.event.getOrderbook({ symbol: tradingSymbol });
    expect(ob.s).toBe(tradingSymbol);
    expect(ob.r.length).toBeLessThanOrEqual(25);
    for (const [ratio, value] of ob.r) {
      expect(Number(ratio)).toBeGreaterThan(0);
      expect(Number(value)).toBeGreaterThan(0);
    }
    expect(ob.u).toBeGreaterThan(0);
  });

  it('event WS: orderbook.25 snapshot feeds the local book; publicTrade subscribe ack', async () => {
    const snap = (await firstFrame('event', eventOrderbookTopic(tradingSymbol), (m) => m?.topic === eventOrderbookTopic(tradingSymbol))) as EventOrderbookPush;
    expect(snap.type).toBe('snapshot');
    const book = applyEventOrderbookPush(undefined, snap)!;
    expect(getEventOrderbookLevels(book).length).toBe(snap.data.r.length);
    const ack = await firstFrame('event', eventPublicTradeTopic(tradingSymbol), (m) => isWsSubscribeAck(m) !== null);
    expect(isWsSubscribeAck(ack)).toBe(true);
  });

  it('rfq WS: rfq.open.public.trades subscribe ack', async () => {
    const ack = await firstFrame('rfq', RFQ_PUBLIC_TRADES_TOPIC, (m) => isWsSubscribeAck(m) !== null);
    expect(isWsSubscribeAck(ack)).toBe(true);
  });

  it('rfq REST is signed: an unsigned public-trades call is rejected with 10001 (apiKey is missing)', async () => {
    const err: any = await c.request('GET', '/v5/rfq/public-trades', { limit: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BybitApiError);
    expect(err.retCode).toBe(10001);
  });
});
