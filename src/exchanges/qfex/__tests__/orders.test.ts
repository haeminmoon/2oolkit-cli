import { describe, expect, it } from 'vitest';
import { QfexValidationError } from '../errors';
import {
  buildAddOrderParams,
  buildCancelOrderParams,
  buildLeverageParams,
  buildModifyOrderParams,
  buildModifyStopOrderParams,
  buildStopOrderParams,
  buildTwapParams,
  checkOrderAgainstMarket,
  decimalsOf,
  floorToLot,
  roundToTick,
  summarizeFills,
} from '../orders';
import type { QfexFill, QfexRefdataSymbol } from '../types';
import { num, stringifyWire, toPlain } from '../wire';

const base = { symbol: 'AAPL-USD', side: 'BUY' as const };

describe('qfex wire numbers', () => {
  it('writes decimal strings verbatim as JSON numbers', () => {
    expect(stringifyWire({ q: num('0.010'), p: num('123456789.123456789'), s: 'x', b: false, u: undefined, n: null })).toBe(
      '{"q":0.010,"p":123456789.123456789,"s":"x","b":false,"n":null}',
    );
    expect(stringifyWire({ a: [num('1.10'), 2] })).toBe('{"a":[1.10,2]}');
    expect(num(1e-7).value).toBe('0.0000001');
    expect(() => num('1e5')).toThrow();
    expect(() => num('abc')).toThrow();
  });
});

describe('qfex add_order builder', () => {
  it('LIMIT: documented field names, boolean reduce_only, generated 36-char client id', () => {
    const p = toPlain<Record<string, unknown>>(buildAddOrderParams({ ...base, orderType: 'LIMIT', timeInForce: 'GTC', quantity: '0.010', price: '320.00' }));
    expect(p).toMatchObject({
      symbol: 'AAPL-USD',
      side: 'BUY',
      order_type: 'LIMIT',
      order_time_in_force: 'GTC',
      quantity: 0.01,
      price: 320,
      reduce_only: false,
    });
    expect(String(p.client_order_id)).toHaveLength(36);
    expect(p).not.toHaveProperty('take_profit');
    expect(p).not.toHaveProperty('dark');
  });

  it('keeps the exact decimal text on the wire', () => {
    const params = buildAddOrderParams({ ...base, orderType: 'LIMIT', timeInForce: 'GTC', quantity: '0.30000000000000004', price: '0.1', clientOrderId: 'c' });
    expect(stringifyWire(params)).toContain('"quantity":0.30000000000000004');
  });

  it('MARKET: price must be present and exactly 0; IOC or FOK only', () => {
    const p = toPlain<Record<string, unknown>>(buildAddOrderParams({ ...base, side: 'SELL', orderType: 'MARKET', timeInForce: 'IOC', quantity: 1, reduceOnly: true }));
    expect(p.price).toBe(0);
    expect(p.reduce_only).toBe(true);
    expect(() => buildAddOrderParams({ ...base, orderType: 'MARKET', timeInForce: 'FOK', quantity: 1 })).not.toThrow();
    expect(() => buildAddOrderParams({ ...base, orderType: 'MARKET', timeInForce: 'GTC', quantity: 1 })).toThrow(/IOC or FOK/);
    expect(() => buildAddOrderParams({ ...base, orderType: 'MARKET', timeInForce: 'IOC', quantity: 1, price: '100' })).toThrow(/price/);
  });

  it('dark, attached TP/SL', () => {
    const p = toPlain<Record<string, unknown>>(
      buildAddOrderParams({ ...base, orderType: 'ALO', timeInForce: 'GTC', quantity: 1, price: 100, dark: true, takeProfit: '120', stopLoss: '90' }),
    );
    expect(p).toMatchObject({ dark: true, take_profit: 120, stop_loss: 90, order_type: 'ALO' });
    // docs: "use 0 when unused"
    const z = toPlain<Record<string, unknown>>(buildAddOrderParams({ ...base, orderType: 'LIMIT', timeInForce: 'GTC', quantity: 1, price: 100, takeProfit: '0', stopLoss: 0 }));
    expect(z).toMatchObject({ take_profit: 0, stop_loss: 0 });
    expect(() => buildAddOrderParams({ ...base, orderType: 'LIMIT', timeInForce: 'GTC', quantity: 1, price: 100, stopLoss: '-1' })).toThrow(/stop_loss must be a non-negative/);
  });

  it.each([
    ['ALO + IOC', { orderType: 'ALO', timeInForce: 'IOC', quantity: 1, price: 100 }, /GTC/],
    ['LIMIT without price', { orderType: 'LIMIT', timeInForce: 'GTC', quantity: 1 }, /price/],
    ['LIMIT price 0', { orderType: 'LIMIT', timeInForce: 'GTC', quantity: 1, price: 0 }, /price/],
    ['quantity 0', { orderType: 'LIMIT', timeInForce: 'GTC', quantity: 0, price: 100 }, /quantity/],
    ['quantity NaN', { orderType: 'LIMIT', timeInForce: 'GTC', quantity: 'abc', price: 100 }, /quantity/],
    ['negative quantity', { orderType: 'LIMIT', timeInForce: 'GTC', quantity: '-1', price: 100 }, /quantity/],
    ['client id 37 chars', { orderType: 'LIMIT', timeInForce: 'GTC', quantity: 1, price: 100, clientOrderId: 'x'.repeat(37) }, /1-36/],
    ['empty client id', { orderType: 'LIMIT', timeInForce: 'GTC', quantity: 1, price: 100, clientOrderId: '' }, /1-36/],
    ['bad TIF', { orderType: 'LIMIT', timeInForce: 'DAY', quantity: 1, price: 100 }, /time_in_force/],
    ['dark stop', { orderType: 'STOP_LOSS', timeInForce: 'GTC', quantity: 1, price: 100, dark: true }, /dark/],
  ])('rejects %s', (_n, extra, re) => {
    expect(() => buildAddOrderParams({ ...base, ...(extra as object) } as never)).toThrow(QfexValidationError);
    expect(() => buildAddOrderParams({ ...base, ...(extra as object) } as never)).toThrow(re as RegExp);
  });

  it('rejects Bybit-style "Buy"', () => {
    expect(() => buildAddOrderParams({ ...base, side: 'Buy' as never, orderType: 'LIMIT', timeInForce: 'GTC', quantity: 1, price: 1 })).toThrow(/side/);
  });
});

describe('qfex other builders', () => {
  it('stop order: TAKE_PROFIT/STOP_LOSS via add_order, trigger in price, legacy GTC, no reduce_only', () => {
    const p = toPlain<Record<string, unknown>>(
      buildStopOrderParams({ symbol: 'AAPL-USD', side: 'SELL', stopType: 'STOP_LOSS', quantity: '1', triggerPrice: '190.5', clientOrderId: 'sl-1' }),
    );
    expect(p).toEqual({
      symbol: 'AAPL-USD',
      side: 'SELL',
      order_type: 'STOP_LOSS',
      order_time_in_force: 'GTC',
      quantity: 1,
      price: 190.5,
      client_order_id: 'sl-1',
    });
  });

  it('modify_order requires every mandatory field', () => {
    const p = toPlain(
      buildModifyOrderParams({ orderId: 'o1', symbol: 'AAPL-USD', side: 'BUY', orderType: 'LIMIT', reduceOnly: false, quantity: '2', price: '200', takeProfit: '0' }),
    );
    expect(p).toEqual({ order_id: 'o1', symbol: 'AAPL-USD', side: 'BUY', order_type: 'LIMIT', reduce_only: false, quantity: 2, price: 200, take_profit: 0 });
    expect(() => buildModifyOrderParams({ orderId: 'o1', symbol: 'X-USD', side: 'BUY', orderType: 'LIMIT', reduceOnly: undefined as never, quantity: 1, price: 1 })).toThrow(
      /reduce_only/,
    );
  });

  it('modify_order: optional previous_request_id / previous_*_margin pass through (integers only)', () => {
    const req = { orderId: 'o1', symbol: 'AAPL-USD', side: 'SELL' as const, orderType: 'ALO' as const, reduceOnly: true, quantity: '1', price: '201' };
    expect(toPlain(buildModifyOrderParams({ ...req, previousRequestId: 'r-9', previousOrderMargin: 12345, previousAccountOrderMargin: 0 }))).toEqual({
      order_id: 'o1',
      symbol: 'AAPL-USD',
      side: 'SELL',
      order_type: 'ALO',
      reduce_only: true,
      quantity: 1,
      price: 201,
      previous_request_id: 'r-9',
      previous_order_margin: 12345,
      previous_account_order_margin: 0,
    });
    // null previous_request_id is the same as omitting it
    expect(toPlain(buildModifyOrderParams({ ...req, previousRequestId: null }))).not.toHaveProperty('previous_request_id');
    expect(() => buildModifyOrderParams({ ...req, previousOrderMargin: 1.5 })).toThrow(/previous_order_margin must be an integer/);
  });

  it('modify_stop_order', () => {
    expect(
      toPlain(buildModifyStopOrderParams({ stopOrderId: 's1', symbol: 'AAPL-USD', side: 'BUY', stopType: 'TAKE_PROFIT', quantity: 2, triggerPrice: 200 })),
    ).toEqual({ stop_order_id: 's1', symbol: 'AAPL-USD', side: 'BUY', order_type: 'TAKE_PROFIT', quantity: 2, price: 200 });
  });

  it('cancel_order puts every identifier in order_id', () => {
    expect(buildCancelOrderParams({ symbol: 'AAPL-USD', id: 'abc' })).toEqual({ order_id: 'abc', symbol: 'AAPL-USD', cancel_order_id_type: 'order_id' });
    expect(buildCancelOrderParams({ symbol: 'AAPL-USD', id: 'my', idType: 'client_twap_id' }).cancel_order_id_type).toBe('client_twap_id');
    expect(() => buildCancelOrderParams({ symbol: 'AAPL-USD', id: 'x', idType: 'foo' as never })).toThrow();
  });

  it('add_twap validation rules', () => {
    const p = toPlain<Record<string, unknown>>(
      buildTwapParams({ symbol: 'AAPL-USD', side: 'BUY', totalQuantity: '10', numOrders: 5, orderIntervalSecs: 30, clientTwapId: 't1', startTime: 1785499200.25, worstPrice: '250' }),
    );
    expect(p).toEqual({
      symbol: 'AAPL-USD',
      side: 'BUY',
      total_quantity: 10,
      num_orders: 5,
      order_interval_secs: 30,
      reduce_only: false,
      client_twap_id: 't1',
      start_time: 1785499200.25,
      worst_price: 250,
    });
    expect(() => buildTwapParams({ symbol: 'A-USD', side: 'BUY', totalQuantity: 1, numOrders: 1, orderIntervalSecs: 30 })).toThrow(/num_orders/);
    expect(() => buildTwapParams({ symbol: 'A-USD', side: 'BUY', totalQuantity: 1, numOrders: 2, orderIntervalSecs: 29 })).toThrow(/30/);
  });

  it('leverage >= 1', () => {
    expect(toPlain(buildLeverageParams('AAPL-USD', '20'))).toEqual({ symbol: 'AAPL-USD', leverage: 20 });
    expect(() => buildLeverageParams('AAPL-USD', '0.5')).toThrow(/>= 1/);
  });
});

describe('qfex precision helpers', () => {
  it('rounds to tick and floors to lot without float error', () => {
    expect(roundToTick('320.005', '0.01')).toBe('320.01');
    expect(roundToTick('320.005', '0.01', 'floor')).toBe('320');
    expect(roundToTick('320.001', '0.05', 'ceil')).toBe('320.05');
    expect(floorToLot('0.3', '0.1')).toBe('0.3');
    expect(floorToLot('1.23456', '0.001')).toBe('1.234');
    expect(floorToLot('0.0009', '0.001')).toBe('0');
    expect(decimalsOf('0.001')).toBe(3);
    expect(decimalsOf('5')).toBe(0);
  });

  const market = {
    symbol: 'AAPL-USD',
    tick_size: '0.01',
    lot_size: '0.001',
    min_quantity: '0.01',
    max_quantity: '10000000',
    min_price: '300',
    max_price: '360',
    order_types: ['LIMIT', 'MARKET', 'ALO'],
    status: 'ACTIVE',
  } as unknown as QfexRefdataSymbol;

  it('checks lot/tick/min-max/type/status and warns on the price band', () => {
    expect(checkOrderAgainstMarket(market, { orderType: 'LIMIT', side: 'BUY', quantity: '0.010', price: '320.00' })).toEqual({ errors: [], warnings: [] });
    const bad = checkOrderAgainstMarket(market, { orderType: 'LIMIT', side: 'BUY', quantity: '0.0105', price: '320.005' });
    expect(bad.errors).toHaveLength(2);
    expect(checkOrderAgainstMarket(market, { orderType: 'LIMIT', quantity: '0.001', price: '320' }).errors[0]).toMatch(/min_quantity/);
    expect(checkOrderAgainstMarket(market, { orderType: 'LIMIT', side: 'BUY', quantity: '1', price: '400' }).warnings[0]).toMatch(/band/);
    // stop orders: lot size yes, min/max quantity no
    expect(checkOrderAgainstMarket(market, { orderType: 'STOP_LOSS', quantity: '0.001', price: '310' }).errors).toEqual([]);
    expect(checkOrderAgainstMarket({ ...market, status: 'INACTIVE' }, { orderType: 'MARKET', quantity: '1' }).errors[0]).toMatch(/INACTIVE/);
  });

  it('summarizes fills exactly and deduplicates by trade_id', () => {
    const f = (id: string, q: number, p: number, fee = 0.01) => ({ trade_id: id, quantity: q, price: p, fee }) as unknown as QfexFill;
    const s = summarizeFills([f('a', 0.1, 100.1), f('b', 0.2, 100.2), f('b', 0.2, 100.2)]);
    expect(s).toEqual({ fills: 2, filledQuantity: '0.3', averagePrice: '100.166666666667', notional: '30.05', fees: '0.02' });
    expect(summarizeFills([]).averagePrice).toBe('0');
  });
});
