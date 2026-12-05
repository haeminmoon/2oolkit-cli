import { describe, expect, it } from 'vitest';
import { buildTossConditionalOrder, buildTossConditionalOrderModify, buildTossOrder, buildTossOrderModify } from '../builders';
import { isKrSymbol, toKstDate, toKstIso } from '../util';

describe('buildTossOrder', () => {
  it('KR limit buy → quantity-based LIMIT body', () => {
    expect(buildTossOrder({ symbol: '005930', side: 'buy', type: 'limit', qty: '10', price: '70000' })).toEqual({
      symbol: '005930',
      side: 'BUY',
      orderType: 'LIMIT',
      quantity: '10',
      price: '70000',
    });
  });

  it('passes tif, clientOrderId and confirmHighValueOrder', () => {
    expect(
      buildTossOrder({ symbol: 'AAPL', side: 'SELL', type: 'LIMIT', qty: '3', price: '201.25', tif: 'cls', clientOrderId: 'bot-1_a', confirmHighValue: true }),
    ).toEqual({ symbol: 'AAPL', side: 'SELL', orderType: 'LIMIT', quantity: '3', price: '201.25', timeInForce: 'CLS', clientOrderId: 'bot-1_a', confirmHighValueOrder: true });
  });

  it('US amount order → amount-based MARKET body (buy or sell)', () => {
    expect(buildTossOrder({ symbol: 'AAPL', side: 'buy', type: 'market', amount: '100.5' })).toEqual({
      symbol: 'AAPL',
      side: 'BUY',
      orderType: 'MARKET',
      orderAmount: '100.5',
    });
    expect(buildTossOrder({ symbol: 'TSLA', side: 'sell', type: 'market', amount: '50' })).toMatchObject({ side: 'SELL', orderAmount: '50' });
  });

  it('enforces exactly one of qty / amount', () => {
    expect(() => buildTossOrder({ symbol: 'AAPL', side: 'buy', type: 'market' })).toThrow(/exactly one/);
    expect(() => buildTossOrder({ symbol: 'AAPL', side: 'buy', type: 'market', qty: '1', amount: '10' })).toThrow(/exactly one/);
  });

  it('amount orders: US + MARKET only, no price / tif', () => {
    expect(() => buildTossOrder({ symbol: '005930', side: 'buy', type: 'market', amount: '10000' })).toThrow(/US stocks only/);
    expect(() => buildTossOrder({ symbol: 'AAPL', side: 'buy', type: 'limit', amount: '10' })).toThrow(/--type market/);
    expect(() => buildTossOrder({ symbol: 'AAPL', side: 'buy', type: 'market', amount: '10', tif: 'day' })).toThrow(/--tif/);
  });

  it('price required for LIMIT, forbidden for MARKET', () => {
    expect(() => buildTossOrder({ symbol: '005930', side: 'buy', type: 'limit', qty: '1' })).toThrow(/require --price/);
    expect(() => buildTossOrder({ symbol: '005930', side: 'buy', type: 'market', qty: '1', price: '70000' })).toThrow(/not allowed for market/);
  });

  it('fractional quantity only for US market sell, max 6 decimals', () => {
    expect(buildTossOrder({ symbol: 'AAPL', side: 'sell', type: 'market', qty: '0.123456' })).toMatchObject({ quantity: '0.123456' });
    expect(() => buildTossOrder({ symbol: 'AAPL', side: 'sell', type: 'market', qty: '0.1234567' })).toThrow(/6 decimals/);
    expect(() => buildTossOrder({ symbol: 'AAPL', side: 'buy', type: 'market', qty: '0.5' })).toThrow(/fractional/);
    expect(() => buildTossOrder({ symbol: '005930', side: 'sell', type: 'market', qty: '1.5' })).toThrow(/fractional/);
  });

  it('price precision: KR integer, US ≥$1 2dp / <$1 4dp', () => {
    expect(() => buildTossOrder({ symbol: '005930', side: 'buy', type: 'limit', qty: '1', price: '70000.5' })).toThrow(/integer/);
    expect(() => buildTossOrder({ symbol: 'AAPL', side: 'buy', type: 'limit', qty: '1', price: '201.255' })).toThrow(/2 decimals/);
    expect(buildTossOrder({ symbol: 'SNDL', side: 'buy', type: 'limit', qty: '1', price: '0.5123' })).toMatchObject({ price: '0.5123' });
    expect(() => buildTossOrder({ symbol: 'SNDL', side: 'buy', type: 'limit', qty: '1', price: '0.51234' })).toThrow(/4 decimals/);
  });

  it('tif rules: CLS = US LIMIT only, OPG = KR only', () => {
    expect(() => buildTossOrder({ symbol: '005930', side: 'buy', type: 'limit', qty: '1', price: '70000', tif: 'cls' })).toThrow(/US limit/);
    expect(() => buildTossOrder({ symbol: 'AAPL', side: 'buy', type: 'market', qty: '1', tif: 'cls' })).toThrow(/US limit/);
    expect(() => buildTossOrder({ symbol: 'AAPL', side: 'buy', type: 'limit', qty: '1', price: '1', tif: 'opg' })).toThrow(/KR/);
    expect(buildTossOrder({ symbol: '005930', side: 'buy', type: 'market', qty: '1', tif: 'opg' })).toMatchObject({ timeInForce: 'OPG' });
    expect(() => buildTossOrder({ symbol: '005930', side: 'buy', type: 'limit', qty: '1', price: '1', tif: 'gtc' })).toThrow(/tif/);
  });

  it('KR high-value guard with decimal math (≥ 1억 needs the flag, > 30억 rejected)', () => {
    expect(() => buildTossOrder({ symbol: '005930', side: 'buy', type: 'limit', qty: '1000', price: '100000' })).toThrow(/100,000,000/);
    expect(buildTossOrder({ symbol: '005930', side: 'buy', type: 'limit', qty: '999', price: '100000' })).toMatchObject({ quantity: '999' });
    expect(buildTossOrder({ symbol: '005930', side: 'buy', type: 'limit', qty: '1000', price: '100000', confirmHighValue: true })).toMatchObject({
      confirmHighValueOrder: true,
    });
    expect(() => buildTossOrder({ symbol: '005930', side: 'buy', type: 'limit', qty: '30001', price: '100000', confirmHighValue: true })).toThrow(/maximum/);
  });

  it('validates symbol, side, numbers and clientOrderId', () => {
    expect(() => buildTossOrder({ symbol: '005 930', side: 'buy', type: 'limit', qty: '1', price: '1' })).toThrow(/symbol/);
    expect(() => buildTossOrder({ symbol: 'AAPL', side: 'long', type: 'limit', qty: '1', price: '1' })).toThrow(/side/);
    expect(() => buildTossOrder({ symbol: 'AAPL', side: 'buy', type: 'limit', qty: '-1', price: '1' })).toThrow(/positive/);
    expect(() => buildTossOrder({ symbol: 'AAPL', side: 'buy', type: 'limit', qty: '0', price: '1' })).toThrow(/positive/);
    expect(() => buildTossOrder({ symbol: 'AAPL', side: 'buy', type: 'limit', qty: '1e3', price: '1' })).toThrow(/positive/);
    expect(() => buildTossOrder({ symbol: 'AAPL', side: 'buy', type: 'limit', qty: '1', price: '1', clientOrderId: 'x'.repeat(37) })).toThrow(/client-id/);
    expect(() => buildTossOrder({ symbol: 'AAPL', side: 'buy', type: 'limit', qty: '1', price: '1', clientOrderId: 'a b' })).toThrow(/client-id/);
  });
});

describe('buildTossOrderModify', () => {
  it('requires an explicit type; LIMIT needs price, MARKET forbids it', () => {
    expect(() => buildTossOrderModify({ type: '' })).toThrow(/type/);
    expect(() => buildTossOrderModify({ type: 'limit', qty: '5' })).toThrow(/--price/);
    expect(() => buildTossOrderModify({ type: 'market', price: '1' })).toThrow(/not allowed/);
    expect(buildTossOrderModify({ type: 'market', qty: '5' })).toEqual({ orderType: 'MARKET', quantity: '5' });
  });

  it('KR requires an integer quantity; US forbids quantity (when --symbol is given)', () => {
    expect(buildTossOrderModify({ type: 'limit', price: '71000', qty: '10', symbol: '005930' })).toEqual({ orderType: 'LIMIT', price: '71000', quantity: '10' });
    expect(() => buildTossOrderModify({ type: 'limit', price: '71000', symbol: '005930' })).toThrow(/require --qty/);
    expect(() => buildTossOrderModify({ type: 'limit', price: '201.5', qty: '1', symbol: 'AAPL' })).toThrow(/US orders/);
    expect(buildTossOrderModify({ type: 'limit', price: '201.5', symbol: 'AAPL', confirmHighValue: true })).toEqual({
      orderType: 'LIMIT',
      price: '201.5',
      confirmHighValueOrder: true,
    });
    expect(() => buildTossOrderModify({ type: 'limit', price: '1', qty: '1.5' })).toThrow(/integer/);
  });
});

describe('buildTossConditionalOrder', () => {
  const base = { symbol: '005930', qty: '1', expireDate: '2027-06-30' };

  it('SINGLE market stop-loss', () => {
    expect(buildTossConditionalOrder({ ...base, kind: 'single', type: 'market', first: { side: 'sell', triggerPrice: '65000' } })).toEqual({
      symbol: '005930',
      type: 'SINGLE',
      quantity: '1',
      orderType: 'MARKET',
      expireDate: '2027-06-30',
      first: { orderSide: 'SELL', triggerPrice: '65000' },
    });
  });

  it('OCO defaults both legs to SELL and checks first trigger > second trigger', () => {
    const body = buildTossConditionalOrder({
      ...base,
      kind: 'oco',
      type: 'limit',
      clientOrderId: 'k1',
      first: { triggerPrice: '80000', price: '80000' },
      second: { triggerPrice: '68000', price: '67000' },
    });
    expect(body).toMatchObject({
      type: 'OCO',
      clientOrderId: 'k1',
      first: { orderSide: 'SELL', triggerPrice: '80000', orderPrice: '80000' },
      second: { orderSide: 'SELL', triggerPrice: '68000', orderPrice: '67000' },
    });
    expect(() =>
      buildTossConditionalOrder({ ...base, kind: 'oco', type: 'limit', first: { triggerPrice: '68000', price: '1' }, second: { triggerPrice: '80000', price: '1' } }),
    ).toThrow(/first trigger price > current price > second/);
  });

  it('OTO defaults to BUY then SELL and rejects other combinations', () => {
    expect(
      buildTossConditionalOrder({ ...base, kind: 'oto', type: 'limit', first: { triggerPrice: '60000', price: '60000' }, second: { triggerPrice: '70000', price: '70000' } }),
    ).toMatchObject({ first: { orderSide: 'BUY' }, second: { orderSide: 'SELL' } });
    expect(() =>
      buildTossConditionalOrder({ ...base, kind: 'oto', type: 'limit', first: { side: 'sell', triggerPrice: '1', price: '1' }, second: { triggerPrice: '1', price: '1' } }),
    ).toThrow(/OTO/);
  });

  it('group rules: OCO/OTO limit only, second leg required/forbidden, limit legs need order prices, side required for SINGLE', () => {
    expect(() =>
      buildTossConditionalOrder({ ...base, kind: 'oco', type: 'market', first: { triggerPrice: '2' }, second: { triggerPrice: '1' } }),
    ).toThrow(/limit only/);
    expect(() => buildTossConditionalOrder({ ...base, kind: 'oco', type: 'limit', first: { triggerPrice: '2', price: '2' } })).toThrow(/second condition/);
    expect(() =>
      buildTossConditionalOrder({ ...base, kind: 'single', type: 'limit', first: { side: 'buy', triggerPrice: '2', price: '2' }, second: { triggerPrice: '1' } }),
    ).toThrow(/one condition/);
    expect(() => buildTossConditionalOrder({ ...base, kind: 'single', type: 'limit', first: { side: 'buy', triggerPrice: '2' } })).toThrow(/--price/);
    expect(() => buildTossConditionalOrder({ ...base, kind: 'single', type: 'market', first: { side: 'buy', triggerPrice: '2', price: '2' } })).toThrow(
      /not allowed/,
    );
    expect(() => buildTossConditionalOrder({ ...base, kind: 'single', type: 'market', first: { triggerPrice: '2' } })).toThrow(/--side/);
    expect(() => buildTossConditionalOrder({ ...base, expireDate: '2027/06/30', kind: 'single', type: 'market', first: { side: 'buy', triggerPrice: '2' } })).toThrow(
      /--expire/,
    );
    expect(() => buildTossConditionalOrder({ ...base, kind: 'single', type: 'market', first: { side: 'buy', triggerPrice: '65000.5' } })).toThrow(/integer/);
  });

  it('KR LIMIT conditional orders: per-leg notional ≥ 1억 needs --confirm-high-value, > 30억 is rejected (decimal math)', () => {
    const big = { ...base, qty: '1000', kind: 'single', type: 'limit', first: { side: 'buy', triggerPrice: '100000', price: '100000' } };
    expect(() => buildTossConditionalOrder(big)).toThrow(/100,000,000 KRW/);
    expect(buildTossConditionalOrder({ ...big, confirmHighValue: true })).toMatchObject({ confirmHighValueOrder: true, quantity: '1000' });
    expect(buildTossConditionalOrder({ ...big, qty: '999' })).not.toHaveProperty('confirmHighValueOrder');
    // OCO: the higher leg decides
    const oco = { ...base, qty: '1300', kind: 'oco', type: 'limit', first: { triggerPrice: '80000', price: '80000' }, second: { triggerPrice: '68000', price: '67000' } };
    expect(() => buildTossConditionalOrder(oco)).toThrow(/≥ 100,000,000/);
    expect(() => buildTossConditionalOrder({ ...big, qty: '30001', confirmHighValue: true })).toThrow(/3,000,000,000/);
    // MARKET legs carry no price: left to the server
    expect(() => buildTossConditionalOrder({ ...base, qty: '100000', kind: 'single', type: 'market', first: { side: 'sell', triggerPrice: '65000' } })).not.toThrow();
    // US: no KRW notional check locally
    expect(() => buildTossConditionalOrder({ ...big, symbol: 'AAPL', first: { side: 'buy', triggerPrice: '100000', price: '100000' } })).not.toThrow();
  });

  it('modify body has no symbol and keeps second leg empty for SINGLE', () => {
    const body = buildTossConditionalOrderModify({ kind: 'single', type: 'limit', qty: '2', expireDate: '2027-01-01', first: { side: 'sell', triggerPrice: '210.5', price: '210' } });
    expect(body).toEqual({ type: 'SINGLE', quantity: '2', orderType: 'LIMIT', expireDate: '2027-01-01', first: { orderSide: 'SELL', triggerPrice: '210.5', orderPrice: '210' } });
    expect('symbol' in body).toBe(false);
  });
});

describe('toss utils', () => {
  it('detects KR codes vs US tickers', () => {
    expect(isKrSymbol('005930')).toBe(true);
    expect(isKrSymbol('0101N0')).toBe(true);
    expect(isKrSymbol('AAPL')).toBe(false);
    expect(isKrSymbol('BRK.B')).toBe(false);
    expect(isKrSymbol('A005930')).toBe(false);
  });

  it('formats KST dates / timestamps', () => {
    expect(toKstDate(Date.parse('2026-12-03T16:00:00Z'))).toBe('2026-12-04');
    expect(toKstIso(Date.parse('2026-03-25T00:00:00Z'))).toBe('2026-03-25T09:00:00+09:00');
  });
});
