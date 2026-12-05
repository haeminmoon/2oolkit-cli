import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActionableError } from '../../../core/errors';
import { BackpackClient } from '../client';
import {
  buildAccountUpdate,
  buildCloseOrder,
  buildOrderPayload,
  buildRawRequest,
  buildRfq,
  buildWithdrawal,
  parseBatchOrders,
  resolveKlineWindow,
} from '../commands';
import { parseSources } from '../commands/borrow';
import { findOpenPosition } from '../commands/position';
import { parseSide } from '../commands/shared';
import { streamNames } from '../commands/stream';
import { exchange } from '../index';
import { BackpackStreams } from '../ws';

describe('backpack order builder', () => {
  it('maps a limit post-only order with TP/SL', () => {
    expect(
      buildOrderPayload({
        symbol: 'SOL_USDC_PERP',
        side: 'Bid',
        type: 'Limit',
        qty: '1',
        price: '140',
        postOnly: true,
        clientId: 5,
        takeProfitPrice: '160',
        takeProfitLimitPrice: '159',
        stopLossPrice: '130',
        stopLossTriggerBy: 'MarkPrice',
      }),
    ).toEqual({
      symbol: 'SOL_USDC_PERP',
      side: 'Bid',
      orderType: 'Limit',
      quantity: '1',
      price: '140',
      postOnly: true,
      clientId: 5,
      takeProfitTriggerPrice: '160',
      takeProfitLimitPrice: '159',
      stopLossTriggerPrice: '130',
      stopLossTriggerBy: 'MarkPrice',
    });
  });

  it('maps a market order by quote quantity and a trigger order', () => {
    expect(buildOrderPayload({ symbol: 'SOL_USDC', side: 'Bid', type: 'Market', quoteQty: '25' })).toEqual({
      symbol: 'SOL_USDC',
      side: 'Bid',
      orderType: 'Market',
      quoteQuantity: '25',
    });
    expect(
      buildOrderPayload({ symbol: 'SOL_USDC_PERP', side: 'Ask', type: 'Market', triggerPrice: '120', triggerQty: '100', triggerBy: 'LastPrice', reduceOnly: true }),
    ).toEqual({
      symbol: 'SOL_USDC_PERP',
      side: 'Ask',
      orderType: 'Market',
      reduceOnly: true,
      triggerPrice: '120',
      triggerBy: 'LastPrice',
      triggerQuantity: '100',
    });
  });

  it('rejects invalid combinations', () => {
    const base = { symbol: 'SOL_USDC', side: 'Bid' as const };
    expect(() => buildOrderPayload({ ...base, type: 'Limit', qty: '1' })).toThrow(/--price/);
    expect(() => buildOrderPayload({ ...base, type: 'Market', qty: '1', price: '1' })).toThrow(/only for limit/);
    expect(() => buildOrderPayload({ ...base, type: 'Market', qty: '1', quoteQty: '1' })).toThrow(/not both/);
    expect(() => buildOrderPayload({ ...base, type: 'Limit', price: '1', quoteQty: '1' })).toThrow(/quote-qty/);
    expect(() => buildOrderPayload({ ...base, type: 'Market' })).toThrow(/--qty or --quote-qty/);
    expect(() => buildOrderPayload({ ...base, type: 'Limit', qty: '1', price: '1', postOnly: true, tif: 'IOC' })).toThrow(/post-only/);
    expect(() => buildOrderPayload({ ...base, type: 'Limit', qty: '1', price: '1', triggerBy: 'MarkPrice' })).toThrow(/trigger-price/);
    expect(() => buildOrderPayload({ ...base, type: 'Limit', qty: '1', price: '1', stopLossLimitPrice: '1' })).toThrow(/stop-loss-price/);
  });

  it('validates batches', () => {
    expect(parseBatchOrders([{ symbol: 'A', side: 'Bid', orderType: 'Limit', price: '1', quantity: '1' }])).toHaveLength(1);
    expect(() => parseBatchOrders({})).toThrow(/array/);
    expect(() => parseBatchOrders([])).toThrow(/1\.\.50/);
    expect(() => parseBatchOrders([{ symbol: 'A', side: 'Bid' }])).toThrow(/orderType/);
    expect(() => parseBatchOrders([{ symbol: 'A', side: 'Bid', orderType: 'Limit', price: 1.5 }])).toThrow(/decimal string/);
  });

  it('builds reduce-only close orders from positions', () => {
    expect(buildCloseOrder({ symbol: 'SOL_USDC_PERP', netQuantity: '-2.5' })).toEqual({
      symbol: 'SOL_USDC_PERP',
      side: 'Bid',
      orderType: 'Market',
      quantity: '2.5',
      reduceOnly: true,
    });
    expect(buildCloseOrder({ symbol: 'SOL_USDC_PERP', netQuantity: '3' }, { qty: '1', price: '150' })).toMatchObject({
      side: 'Ask',
      orderType: 'Limit',
      quantity: '1',
      price: '150',
    });
    expect(() => buildCloseOrder({ symbol: 'X', netQuantity: '0' })).toThrow(/no open position/);
    expect(() => buildCloseOrder({ symbol: 'X', netQuantity: '1' }, { qty: '2' })).toThrow(/exceeds/);
  });
});

describe('backpack position close lookup', () => {
  afterEach(() => vi.unstubAllGlobals());
  const client = () =>
    new BackpackClient({ apiKey: '11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=', secretKey: 'nWGxne/9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A=' });
  const reply = (status: number, body: unknown) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));

  it('returns the position for the symbol', async () => {
    reply(200, [{ symbol: 'SOL_USDC_PERP', netQuantity: '-2.5' }]);
    expect(await findOpenPosition(client(), 'SOL_USDC_PERP')).toEqual({ symbol: 'SOL_USDC_PERP', netQuantity: '-2.5' });
  });

  it('maps the documented 404 "Position not found" and an empty list to an actionable error', async () => {
    reply(404, { code: 'RESOURCE_NOT_FOUND', message: 'Position not found' });
    await expect(findOpenPosition(client(), 'SOL_USDC_PERP')).rejects.toBeInstanceOf(ActionableError);
    reply(200, []);
    await expect(findOpenPosition(client(), 'SOL_USDC_PERP')).rejects.toThrow(/no open position/);
  });

  it('keeps other errors', async () => {
    reply(500, { code: 'SERVER_ERROR', message: 'boom' });
    await expect(findOpenPosition(client(), 'SOL_USDC_PERP')).rejects.toThrow(/boom/);
  });
});

describe('backpack CLI helpers', () => {
  it('parses sides', () => {
    expect(parseSide('buy')).toBe('Bid');
    expect(parseSide('SELL')).toBe('Ask');
    expect(parseSide('bid')).toBe('Bid');
    expect(() => parseSide('up')).toThrow();
  });

  it('resolves kline windows in seconds', () => {
    const now = 1_700_000_000_000;
    expect(resolveKlineWindow({ interval: '1h' }, now)).toEqual({
      startTime: 1_700_000_000 - 100 * 3600,
      endTime: 1_700_000_000,
      maxBars: undefined,
      paginate: false,
    });
    expect(resolveKlineWindow({ interval: '1m', start: 1_699_000_000_000, end: 1_699_000_060_000 }, now)).toEqual({
      startTime: 1_699_000_000,
      endTime: 1_699_000_060,
      maxBars: undefined,
      paginate: false,
    });
    expect(() => resolveKlineWindow({ interval: '1m', count: 2001 }, now)).toThrow(/at most 2000/);
    expect(resolveKlineWindow({ interval: '1m', count: 5000, paginate: true }, now).maxBars).toBe(5000);
    expect(() => resolveKlineWindow({ interval: '7m' }, now)).toThrow(/interval/);
  });

  it('builds account updates', () => {
    expect(buildAccountUpdate({ autoLend: false, leverageLimit: '5' })).toEqual({ autoLend: false, leverageLimit: '5' });
    expect(() => buildAccountUpdate({})).toThrow(/nothing to update/);
  });

  it('builds withdrawals', () => {
    expect(buildWithdrawal({ asset: 'USDC', blockchain: 'Solana', address: 'a', qty: '1', twoFactorToken: 't' })).toEqual({
      address: 'a',
      blockchain: 'Solana',
      quantity: '1',
      symbol: 'USDC',
      twoFactorToken: 't',
    });
    expect(() => buildWithdrawal({ asset: 'USDC', blockchain: 'Solana', address: 'a', qty: '1', clientId: 'fulfill-1' })).toThrow(/reserved/);
    expect(() => buildWithdrawal({ asset: 'USDC', blockchain: 'Solana', address: 'a', qty: '1', recipientInfo: {} })).toThrow(/withdrawal_address_id/);
  });

  it('builds RFQs', () => {
    expect(buildRfq({ symbol: 'AAPL.US_USDC_RFQ', side: 'Bid', qty: '1', mode: 'Immediate', price: '200', orderExpiry: 123 })).toEqual({
      symbol: 'AAPL.US_USDC_RFQ',
      side: 'Bid',
      quantity: '1',
      price: '200',
      executionMode: 'Immediate',
      orderExpiryTime: 123,
    });
    expect(() => buildRfq({ symbol: 'X', side: 'Bid' })).toThrow(/exactly one/);
    expect(() => buildRfq({ symbol: 'X', side: 'Bid', qty: '1', mode: 'Immediate' })).toThrow(/--price/);
    expect(() => buildRfq({ symbol: 'X', side: 'Bid', qty: '1', orderExpiry: 1 })).toThrow(/order-expiry/);
  });

  it('builds raw requests', () => {
    expect(buildRawRequest({ method: 'get', path: 'api/v1/capital', private: true })).toEqual({
      method: 'GET',
      path: '/api/v1/capital',
      params: undefined,
      signed: true,
      instruction: 'balanceQuery',
    });
    expect(buildRawRequest({ method: 'GET', path: '/api/v1/depth', params: { symbol: 'SOL_USDC' } }).signed).toBe(false);
    expect(() => buildRawRequest({ method: 'GET', path: '/wapi/v1/portfolio/position', private: true })).toThrow(/instruction/);
    expect(buildRawRequest({ method: 'GET', path: '/x', instruction: 'positionQuery' }).signed).toBe(true);
    expect(() => buildRawRequest({ method: 'GET', path: '/api/v1/depth?symbol=X' })).toThrow(/--params/);
    expect(() => buildRawRequest({ method: 'TRACE', path: '/x' })).toThrow();
  });

  it('builds stream names', () => {
    expect(streamNames('SOL_USDC, BTC_USDC', BackpackStreams.trade)).toEqual(['trade.SOL_USDC', 'trade.BTC_USDC']);
    expect(BackpackStreams.depth('SOL_USDC', '200ms')).toBe('depth.200ms.SOL_USDC');
    expect(BackpackStreams.kline('1m', 'SOL_USDC')).toBe('kline.1m.SOL_USDC');
    expect(BackpackStreams.orderUpdate()).toBe('account.orderUpdate');
    expect(BackpackStreams.fundingPayment('SOL_USDC_PERP')).toBe('account.fundingPayment.SOL_USDC_PERP');
  });

  it('validates borrow history sources', () => {
    expect(parseSources('manual, autolend')).toBe('Manual,AutoLend');
    expect(() => parseSources('Nope')).toThrow();
  });

  it('registers every group and marks writes as dry-run', () => {
    const root = new Command('backpack');
    exchange.register(root);
    const groups = root.commands.map((c) => c.name());
    expect(groups).toEqual(['market', 'account', 'order', 'position', 'borrow', 'wallet', 'rfq', 'stock', 'stream', 'raw']);
    const all = root.commands.flatMap((g) => (g.commands.length ? g.commands : [g]));
    const writes = all.filter((c) => c.options.some((o) => o.long === '--yes'));
    expect(writes.map((c) => `${c.parent?.name()} ${c.name()}`).sort()).toEqual(
      [
        'account convert-dust',
        'account update',
        'backpack raw',
        'borrow execute',
        'order batch',
        'order cancel',
        'order cancel-all',
        'order create',
        'position close',
        'position leverage',
        'rfq accept',
        'rfq cancel',
        'rfq quote',
        'rfq submit',
        'wallet withdraw',
      ].sort(),
    );
  });
});
