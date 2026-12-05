import { describe, expect, it } from 'vitest';
import {
  buildCancelOrder,
  buildCandleRequest,
  buildFractionalBuy,
  buildFractionalCancel,
  buildFractionalSell,
  buildGoldCancel,
  buildGoldOrder,
  buildModifyOrder,
  buildReserveCancel,
  buildReserveModifyEnd,
  buildReserveModifyPrice,
  buildReserveOrder,
  buildSectorCandleRequest,
  buildStockOrder,
  buildUsCancel,
  buildUsCandleRequest,
  buildUsModify,
  buildUsOrder,
  buildUsReserveCancel,
  buildUsReserveOrder,
  normalizeCandles,
  orderbookLadder,
  parseCandleInterval,
  parseStockSymbol,
  quoteCode,
  resolveOrderType,
  signedNumber,
  todayKst,
  unsigned,
} from '../builders';

describe('kiwoom symbols', () => {
  it('accepts plain, A-prefixed, venue-suffixed and alphanumeric codes', () => {
    expect(parseStockSymbol('005930')).toEqual({ code: '005930', exchange: undefined });
    expect(parseStockSymbol('A005930')).toEqual({ code: '005930', exchange: undefined });
    expect(parseStockSymbol('005930_NX')).toEqual({ code: '005930', exchange: 'NXT' });
    expect(parseStockSymbol('005930_al')).toEqual({ code: '005930', exchange: 'SOR' });
    expect(parseStockSymbol('0088K0').code).toBe('0088K0');
    expect(() => parseStockSymbol('5930')).toThrow(/Invalid stock code/);
  });

  it('builds venue-specific quote codes (docs: KRX 039490, NXT 039490_NX, SOR 039490_AL)', () => {
    expect(quoteCode('039490')).toBe('039490');
    expect(quoteCode('039490', 'nxt')).toBe('039490_NX');
    expect(quoteCode('039490', 'SOR')).toBe('039490_AL');
    expect(quoteCode('039490_NX')).toBe('039490_NX');
    expect(() => quoteCode('039490_NX', 'SOR')).toThrow(/NXT code/);
  });
});

describe('kiwoom stock orders', () => {
  it('limit buy → kt10000 with documented field order', () => {
    const r = buildStockOrder({ side: 'buy', symbol: '005930', qty: '10', price: '70000' });
    expect(r.apiId).toBe('kt10000');
    expect(Object.entries(r.params)).toEqual([
      ['dmst_stex_tp', 'KRX'],
      ['stk_cd', '005930'],
      ['ord_qty', '10'],
      ['ord_uv', '70000'],
      ['trde_tp', '0'],
      ['cond_uv', ''],
    ]);
  });

  it('no price → market (3) with empty ord_uv; price on market is rejected', () => {
    expect(buildStockOrder({ side: 'sell', symbol: '005930', qty: '1' }).params).toMatchObject({ trde_tp: '3', ord_uv: '' });
    expect(buildStockOrder({ side: 'sell', symbol: '005930', qty: '1' }).apiId).toBe('kt10001');
    expect(() => buildStockOrder({ side: 'buy', symbol: '005930', qty: '1', price: '1', type: 'market' })).toThrow(/no price/);
  });

  it('maps style + tif to trde_tp codes', () => {
    expect(resolveOrderType('limit', 'ioc', true)).toBe('10');
    expect(resolveOrderType('limit', 'fok', true)).toBe('20');
    expect(resolveOrderType('market', 'ioc', false)).toBe('13');
    expect(resolveOrderType('market', 'fok', false)).toBe('23');
    expect(resolveOrderType('best', undefined, false)).toBe('6');
    expect(resolveOrderType('best', 'fok', false)).toBe('26');
    expect(resolveOrderType('priority', undefined, false)).toBe('7');
    expect(resolveOrderType('mid', 'ioc', false)).toBe('30');
    expect(resolveOrderType('stop-limit', undefined, true)).toBe('28');
    expect(resolveOrderType('81', undefined, false)).toBe('81');
    // GTP variants from the guide's current trde_tp list (40 보통, 46 최유리, 47 최우선)
    expect(resolveOrderType('limit', 'gtp', true)).toBe('40');
    expect(resolveOrderType('best', 'gtp', false)).toBe('46');
    expect(resolveOrderType('priority', 'gtp', false)).toBe('47');
    expect(() => resolveOrderType('market', 'gtp', false)).toThrow(/does not support/);
    // 62 (시간외단일가) is no longer in the guide's list
    expect(() => resolveOrderType('after-hours', undefined, true)).toThrow(/Unknown order type/);
    expect(() => resolveOrderType('62', undefined, true)).toThrow(/Unknown order type/);
    expect(() => resolveOrderType('conditional', 'ioc', true)).toThrow(/does not support/);
    expect(() => resolveOrderType('13', 'ioc', false)).toThrow(/raw trde_tp/);
    expect(() => resolveOrderType('nope', undefined, false)).toThrow(/Unknown order type/);
  });

  it('requires price for priced types and a trigger for stop-limit', () => {
    expect(() => buildStockOrder({ side: 'buy', symbol: '005930', qty: '1', type: 'conditional' })).toThrow(/require --price/);
    expect(() => buildStockOrder({ side: 'buy', symbol: '005930', qty: '1', price: '70000', type: 'stop-limit' })).toThrow(/trigger-price/);
    const stop = buildStockOrder({ side: 'buy', symbol: '005930', qty: '1', price: '70000', type: 'stop-limit', triggerPrice: '69500' });
    expect(stop.params).toMatchObject({ trde_tp: '28', ord_uv: '70000', cond_uv: '69500' });
    expect(() => buildStockOrder({ side: 'buy', symbol: '005930', qty: '1', price: '70000', triggerPrice: '1' })).toThrow(/only applies to stop-limit/);
  });

  it('validates whole shares and whole won', () => {
    expect(() => buildStockOrder({ side: 'buy', symbol: '005930', qty: '1.5', price: '70000' })).toThrow(/whole number/);
    expect(() => buildStockOrder({ side: 'buy', symbol: '005930', qty: '0', price: '70000' })).toThrow(/positive/);
    expect(() => buildStockOrder({ side: 'buy', symbol: '005930', qty: '1', price: '70000.5' })).toThrow(/whole KRW/);
    expect(buildStockOrder({ side: 'buy', symbol: '005930', qty: '007', price: '0070000' }).params).toMatchObject({ ord_qty: '7', ord_uv: '70000' });
  });

  it('routes by venue; the _NX suffix implies NXT', () => {
    expect(buildStockOrder({ side: 'buy', symbol: '005930_NX', qty: '1' }).params.dmst_stex_tp).toBe('NXT');
    expect(buildStockOrder({ side: 'buy', symbol: '005930', qty: '1', exchange: 'sor' }).params.dmst_stex_tp).toBe('SOR');
    expect(() => buildStockOrder({ side: 'buy', symbol: '005930', qty: '1', exchange: 'NYSE' })).toThrow(/Invalid exchange/);
  });

  it('credit orders use kt10006/kt10007; credit sell carries crd_deal_tp / crd_loan_dt', () => {
    expect(buildStockOrder({ side: 'buy', symbol: '005930', qty: '1', price: '70000', credit: true }).apiId).toBe('kt10006');
    expect(() => buildStockOrder({ side: 'sell', symbol: '005930', qty: '1', price: '70000', credit: true })).toThrow(/loan-date/);
    const sell = buildStockOrder({ side: 'sell', symbol: '005930', qty: '1', price: '70000', credit: true, loanDate: '2026-11-03' });
    expect(sell.apiId).toBe('kt10007');
    expect(Object.keys(sell.params)).toEqual(['dmst_stex_tp', 'stk_cd', 'ord_qty', 'ord_uv', 'trde_tp', 'crd_deal_tp', 'crd_loan_dt', 'cond_uv']);
    expect(sell.params).toMatchObject({ crd_deal_tp: '33', crd_loan_dt: '20261103' });
    const sum = buildStockOrder({ side: 'sell', symbol: '005930', qty: '1', credit: true, creditDealType: '99' });
    expect(sum.params.crd_deal_tp).toBe('99');
    expect(sum.params.crd_loan_dt).toBeUndefined();
    expect(() => buildStockOrder({ side: 'sell', symbol: '005930', qty: '1', loanDate: '20261103' })).toThrow(/credit sells/);
  });

  it('modify / cancel (0 = all remaining)', () => {
    const m = buildModifyOrder({ symbol: '005930', orderId: '0000123', qty: '0', price: '71000' });
    expect(m).toEqual({
      apiId: 'kt10002',
      params: { dmst_stex_tp: 'KRX', orig_ord_no: '0000123', stk_cd: '005930', mdfy_qty: '0', mdfy_uv: '71000', mdfy_cond_uv: '' },
    });
    expect(buildModifyOrder({ symbol: '005930', orderId: '1', qty: '1', price: '1', credit: true }).apiId).toBe('kt10008');
    expect(buildCancelOrder({ symbol: '005930', orderId: '0000123' })).toEqual({
      apiId: 'kt10003',
      params: { dmst_stex_tp: 'KRX', orig_ord_no: '0000123', stk_cd: '005930', cncl_qty: '0' },
    });
    expect(buildCancelOrder({ symbol: '005930', orderId: '7', qty: '3', credit: true, exchange: 'NXT' }).apiId).toBe('kt10009');
    expect(() => buildCancelOrder({ symbol: '005930', orderId: 'abc' })).toThrow(/order number/);
  });
});

describe('kiwoom gold & US orders', () => {
  it('gold spot uses 00/10/20 and its own field set', () => {
    expect(buildGoldOrder({ side: 'buy', symbol: 'M04020000', qty: '1', price: '150000' })).toEqual({
      apiId: 'kt50000',
      params: { stk_cd: 'M04020000', ord_qty: '1', ord_uv: '150000', trde_tp: '00' },
    });
    expect(buildGoldOrder({ side: 'sell', symbol: 'm04020100', qty: '2', price: '1', tif: 'fok' }).params).toMatchObject({ stk_cd: 'M04020100', trde_tp: '20' });
    expect(buildGoldCancel({ symbol: 'M04020000', orderId: '12' }).params).toEqual({ orig_ord_no: '12', stk_cd: 'M04020000', cncl_qty: '0' });
    expect(() => buildGoldOrder({ side: 'buy', symbol: '005930', qty: '1', price: '1' })).toThrow(/gold spot code/);
  });

  it('US buy/sell bodies follow ust20000/ust20001 field order', () => {
    expect(buildUsOrder({ side: 'buy', symbol: 'nvda', exchange: 'NASDAQ', qty: '3', price: '120.25' })).toEqual({
      apiId: 'ust20000',
      params: { stex_tp: 'ND', stk_cd: 'NVDA', ord_qty: '3', ord_uv: '120.25', trde_tp: '00' },
    });
    const sell = buildUsOrder({ side: 'sell', symbol: 'AAPL', exchange: 'ND', qty: '1', type: 'stop', stopPrice: '180' });
    expect(Object.entries(sell.params)).toEqual([
      ['stk_cd', 'AAPL'],
      ['stex_tp', 'ND'],
      ['ord_qty', '1'],
      ['ord_uv', ''],
      ['stop_pric', '180'],
      ['trde_tp', '35'],
    ]);
    expect(buildUsOrder({ side: 'buy', symbol: 'SPY', exchange: 'NY', qty: '1' }).params.trde_tp).toBe('03');
    expect(() => buildUsOrder({ side: 'buy', symbol: 'SPY', exchange: 'NY', qty: '1', type: 'moc' })).toThrow(/sell-only/);
    expect(() => buildUsOrder({ side: 'sell', symbol: 'SPY', exchange: 'NY', qty: '1', type: 'stop-limit', price: '1' })).toThrow(/trigger-price/);
    expect(() => buildUsOrder({ side: 'buy', symbol: 'SPY', exchange: 'XX', qty: '1' })).toThrow(/US exchange/);
    expect(buildUsModify({ symbol: 'NVDA', exchange: 'ND', orderId: '123456789', price: '121' }).params).toEqual({
      orig_ord_no: '123456789',
      stex_tp: 'ND',
      stk_cd: 'NVDA',
      mdfy_uv: '121',
      stop_pric: '',
    });
    expect(buildUsCancel({ symbol: 'NVDA', exchange: 'ND', orderId: '9' })).toEqual({ apiId: 'ust20003', params: { orig_ord_no: '9', stex_tp: 'ND', stk_cd: 'NVDA' } });
  });
});

describe('kiwoom chart requests', () => {
  it('parses intervals', () => {
    expect(parseCandleInterval('3t')).toEqual({ kind: 'tick', scope: '3' });
    expect(parseCandleInterval('15m')).toEqual({ kind: 'minute', scope: '15' });
    expect(parseCandleInterval('1M')).toEqual({ kind: 'month' });
    expect(() => parseCandleInterval('2h')).toThrow(/Invalid interval/);
  });

  it('picks the chart TR, list key and body per interval', () => {
    expect(buildCandleRequest({ symbol: '005930', interval: '1d', baseDate: '20261204' })).toEqual({
      apiId: 'ka10081',
      params: { stk_cd: '005930', base_dt: '20261204', upd_stkpc_tp: '1' },
      listKey: 'stk_dt_pole_chart_qry',
      timeKey: 'dt',
    });
    expect(buildCandleRequest({ symbol: '005930', interval: '5m', adjusted: false, exchange: 'NXT' })).toMatchObject({
      apiId: 'ka10080',
      params: { stk_cd: '005930_NX', tic_scope: '5', upd_stkpc_tp: '0' },
      listKey: 'stk_min_pole_chart_qry',
      timeKey: 'cntr_tm',
    });
    expect(buildCandleRequest({ symbol: '005930', interval: '10t' }).apiId).toBe('ka10079');
    expect(buildCandleRequest({ symbol: '005930', interval: '1w' }).listKey).toBe('stk_stk_pole_chart_qry');
    expect(buildCandleRequest({ symbol: '005930', interval: '1y' }).apiId).toBe('ka10094');
    expect(buildCandleRequest({ symbol: '005930', interval: '1d' }).params.base_dt).toBe(todayKst());
    expect(() => buildCandleRequest({ symbol: '005930', interval: '2m' })).toThrow(/minute scope/);
  });

  it('sector and US charts', () => {
    expect(buildSectorCandleRequest({ sector: '001', interval: '1d', baseDate: '20261204' })).toMatchObject({ apiId: 'ka20006', params: { inds_cd: '001', base_dt: '20261204' } });
    expect(buildSectorCandleRequest({ sector: '101', interval: '1y' }).apiId).toBe('ka20019');
    expect(buildUsCandleRequest({ symbol: 'NVDA', exchange: 'ND', interval: '1m', startDate: '20260305', krw: true })).toEqual({
      apiId: 'usa06011',
      params: { stex_tp: 'ND', stk_cd: 'NVDA', strt_dt: '20260305', tic_scope: '1', upd_stkpc_tp: '1', exrt_appl_tp: '1' },
      listKey: 'result_list',
      timeKey: 'cntr_tm',
    });
    expect(buildUsCandleRequest({ symbol: 'NVDA', exchange: 'ND', interval: '1Q' }).apiId).toBe('usa06016');
  });

  it('normalizes candle rows without float math', () => {
    const rows = [
      { dt: '20261204', open_pric: '+70000', high_pric: '+71000', low_pric: '-69000', cur_prc: '+0000070500', trde_qty: '123' },
      { dt: '20261203', open_pric: '69000', high_pric: '70000', low_pric: '68000', cur_prc: '69500', trde_qty: '100' },
      { dt: '20261204', open_pric: '70000', high_pric: '71000', low_pric: '69000', cur_prc: '70600', trde_qty: '130' },
    ];
    expect(normalizeCandles(rows, 'dt')).toEqual([
      { time: '20261203', open: '69000', high: '70000', low: '68000', close: '69500', volume: '100' },
      { time: '20261204', open: '70000', high: '71000', low: '69000', close: '70600', volume: '130' },
    ]);
  });

  it('strips Kiwoom sign/zero padding', () => {
    expect(unsigned('+0000070100')).toBe('70100');
    expect(unsigned('-0.24')).toBe('0.24');
    expect(unsigned('000')).toBe('0');
    expect(signedNumber('-00000196888')).toBe('-196888');
    expect(signedNumber('+12.50')).toBe('12.50');
    expect(signedNumber('-0')).toBe('0');
  });

  it('turns ka10004 into a ladder', () => {
    const ladder = orderbookLadder({ sel_fpr_bid: '+70100', sel_fpr_req: '10', sel_2th_pre_bid: '+70200', sel_2th_pre_req: '5', buy_fpr_bid: '-70000', buy_fpr_req: '7', buy_1th_pre_req_pre: '-2' });
    expect(ladder).toEqual([
      { side: 'ask', level: 2, price: '70200', qty: '5', change: '' },
      { side: 'ask', level: 1, price: '70100', qty: '10', change: '' },
      { side: 'bid', level: 1, price: '70000', qty: '7', change: '-2' },
    ]);
  });
});

/**
 * Reservation / fractional / US reservation bodies. Expected objects are the guide's own request examples
 * (openapi.kiwoom.com, sampData of each field, 2026-12-05) where one exists, in the documented field order.
 */
describe('kiwoom reservation orders (예약주문)', () => {
  it('kt03311 matches the guide example (period fields filled for a period reservation)', () => {
    // guide example: rsrv_ord_tp 1 with strt_dt/end_dt filled; the docs say they are not needed for kind 1,
    // so a kind-1 reservation sends them empty and a period one carries them.
    const once = buildReserveOrder({ side: 'buy', symbol: '005930', qty: '1', price: '300000' });
    expect(Object.entries(once.params)).toEqual([
      ['rsrv_ord_tp', '1'],
      ['trde_tp', '00'],
      ['stk_cd', '005930'],
      ['ord_qty', '1'],
      ['ord_uv', '300000'],
      ['strt_dt', ''],
      ['end_dt', ''],
      ['dmst_stex_tp', 'KRX'],
    ]);
    expect(once.apiId).toBe('kt03311');
    const period = buildReserveOrder({ side: 'sell', symbol: '005930', qty: '1', price: '300000', kind: 'period-remaining', start: '20260814', end: '20260817' });
    expect(period).toEqual({
      apiId: 'kt03312',
      params: { rsrv_ord_tp: '2', trde_tp: '00', stk_cd: '005930', ord_qty: '1', ord_uv: '300000', strt_dt: '20260814', end_dt: '20260817', dmst_stex_tp: 'KRX' },
    });
  });

  it('validates type, price, period and venue as documented', () => {
    expect(buildReserveOrder({ side: 'buy', symbol: '005930', qty: '1' }).params).toMatchObject({ trde_tp: '03', ord_uv: '' });
    expect(buildReserveOrder({ side: 'buy', symbol: '005930', qty: '1', price: '1000', type: 'conditional' }).params.trde_tp).toBe('05');
    expect(buildReserveOrder({ side: 'buy', symbol: '005930_NX', qty: '1', price: '1000' }).params.dmst_stex_tp).toBe('NXT');
    expect(() => buildReserveOrder({ side: 'buy', symbol: '005930', qty: '1', price: '1', type: 'market' })).toThrow(/no price/);
    expect(() => buildReserveOrder({ side: 'buy', symbol: '005930', qty: '1', type: 'limit' })).toThrow(/require --price/);
    expect(() => buildReserveOrder({ side: 'buy', symbol: '005930', qty: '1', kind: '3', start: '20261201', end: '20261210' })).toThrow(/limit orders only/);
    expect(() => buildReserveOrder({ side: 'buy', symbol: '005930', qty: '1', price: '1', kind: '2' })).toThrow(/--start and --end/);
    expect(() => buildReserveOrder({ side: 'buy', symbol: '005930', qty: '1', price: '1', kind: '2', start: '20261201', end: '20270105' })).toThrow(/30 calendar days/);
    expect(() => buildReserveOrder({ side: 'buy', symbol: '005930', qty: '1', price: '1', kind: '2', start: '20261210', end: '20261201' })).toThrow(/before --start/);
    expect(() => buildReserveOrder({ side: 'buy', symbol: '005930', qty: '1', price: '1', start: '20261201' })).toThrow(/only apply to period/);
    expect(() => buildReserveOrder({ side: 'buy', symbol: '005930', qty: '1', price: '1', exchange: 'SOR' })).toThrow(/KRX or NXT/);
  });

  it('credit reservations: kt03315 / kt03316 with the documented crd_deal_tp codes (guide examples)', () => {
    expect(buildReserveOrder({ side: 'buy', symbol: '005930', qty: '1', price: '300000', credit: true })).toEqual({
      apiId: 'kt03315',
      params: { rsrv_ord_tp: '1', trde_tp: '00', crd_deal_tp: '03', crd_loan_dt: '', stk_cd: '005930', ord_qty: '1', ord_uv: '300000', strt_dt: '', end_dt: '', dmst_stex_tp: 'KRX' },
    });
    expect(
      buildReserveOrder({ side: 'sell', symbol: '005930', qty: '1', price: '300000', credit: true, loanDate: '20260814', kind: '2', start: '20260814', end: '20260817' }),
    ).toEqual({
      apiId: 'kt03316',
      params: { rsrv_ord_tp: '2', trde_tp: '00', crd_deal_tp: '33', crd_loan_dt: '20260814', stk_cd: '005930', ord_qty: '1', ord_uv: '300000', strt_dt: '20260814', end_dt: '20260817', dmst_stex_tp: 'KRX' },
    });
    expect(() => buildReserveOrder({ side: 'sell', symbol: '005930', qty: '1', price: '1', credit: true })).toThrow(/loan-date/);
    expect(() => buildReserveOrder({ side: 'buy', symbol: '005930', qty: '1', price: '1', credit: true, creditDealType: '77' })).toThrow(/loan-date/);
    expect(() => buildReserveOrder({ side: 'buy', symbol: '005930', qty: '1', price: '1', credit: true, creditDealType: '33' })).toThrow(/03 \| 77/);
    expect(() => buildReserveOrder({ side: 'buy', symbol: '005930', qty: '1', price: '1', loanDate: '20261201' })).toThrow(/only apply with --credit/);
  });

  it('cancel / modify-price / modify-end match the guide examples', () => {
    expect(buildReserveCancel({ orderDate: '20260814', registeredDate: '20260814', seq: '3', kind: '1' })).toEqual({
      apiId: 'kt03313',
      params: { ord_dt: '20260814', rgst_dt: '20260814', rgst_seq: '3', rsrv_ord_tp: '1' },
    });
    expect(buildReserveModifyPrice({ registeredDate: '20261123', seq: '92', symbol: '000320', price: '70000', kind: 'once' })).toEqual({
      apiId: 'kt03320',
      params: { rgst_dt: '20261123', rgst_seq: '92', trde_tp: '00', stk_cd: '000320', ord_uv: '70000', orig_rsrv_ord_tp: '1', dmst_stex_tp: 'KRX' },
    });
    expect(buildReserveModifyEnd({ registeredDate: '20261123', seq: '94', symbol: '000320', start: '20261123', end: '20261127', kind: '2', exchange: 'NXT' })).toEqual({
      apiId: 'kt03321',
      params: { rgst_dt: '20261123', rgst_seq: '94', trde_tp: '00', stk_cd: '000320', strt_dt: '20261123', end_dt: '20261127', orig_rsrv_ord_tp: '2', dmst_stex_tp: 'NXT' },
    });
    expect(() => buildReserveModifyPrice({ registeredDate: '20261123', seq: '1', symbol: '000320', price: '1', kind: '1', type: 'market' })).toThrow(/단가정정 불가/);
    expect(() => buildReserveModifyEnd({ registeredDate: '20261123', seq: '1', symbol: '000320', start: '20261123', end: '20261127', kind: 'once' })).toThrow(/기간정정 불가/);
    expect(() => buildReserveCancel({ orderDate: '20261201', registeredDate: '20261201', seq: 'x', kind: '1' })).toThrow(/registration sequence/);
  });
});

describe('kiwoom fractional orders (소수점)', () => {
  it('kt14401 / kt14402 match the guide examples; kt14403 cancel', () => {
    expect(buildFractionalBuy({ symbol: '005930', amount: '500000' })).toEqual({ apiId: 'kt14401', params: { stk_cd: '005930', ord_amt: '500000' } });
    expect(buildFractionalSell({ symbol: '005930', qty: '0.1' })).toEqual({ apiId: 'kt14402', params: { stk_cd: '005930', ord_qty: '0.1' } });
    expect(buildFractionalCancel({ symbol: '005930', requestNo: '4', executionDate: '20260812' })).toEqual({
      apiId: 'kt14403',
      params: { ord_exct_dt: '20260812', ord_rqst_no: '4', stk_cd: '005930' },
    });
  });

  it('enforces the documented order units (buy 1,000-won steps, sell 0.001-share steps)', () => {
    expect(() => buildFractionalBuy({ symbol: '005930', amount: '999' })).toThrow(/1,000-won steps/);
    expect(() => buildFractionalBuy({ symbol: '005930', amount: '1500' })).toThrow(/1,000-won steps/);
    expect(buildFractionalBuy({ symbol: '005930', amount: '1000' }).params.ord_amt).toBe('1000');
    expect(() => buildFractionalSell({ symbol: '005930', qty: '0.0005' })).toThrow(/0.001-share/);
    expect(() => buildFractionalSell({ symbol: '005930', qty: '0' })).toThrow(/0.001-share/);
    expect(buildFractionalSell({ symbol: '005930', qty: '0.001' }).params.ord_qty).toBe('0.001');
    expect(() => buildFractionalCancel({ symbol: '005930', requestNo: '1234567890', executionDate: '20260812' })).toThrow(/request number/);
  });
});

describe('kiwoom US reservation orders', () => {
  it('ust21200 matches the guide example; ust21201 carries stop_pric; ust21203 cancel', () => {
    // guide example: rsrv_ord_tp 1, empty period, ND NVDA 1 @ 200
    expect(buildUsReserveOrder({ side: 'buy', symbol: 'NVDA', exchange: 'ND', qty: '1', price: '200' })).toEqual({
      apiId: 'ust21200',
      params: { rsrv_ord_tp: '1', rsrv_strt_dt: '', rsrv_end_dt: '', stex_tp: 'ND', stk_cd: 'NVDA', ord_qty: '1', ord_uv: '200', trde_tp: '00' },
    });
    const sell = buildUsReserveOrder({ side: 'sell', symbol: 'NVDA', exchange: 'ND', qty: '2', type: 'stop-limit', price: '190', stopPrice: '195', kind: 'period-fixed', start: '20261207', end: '20261211' });
    expect(Object.entries(sell.params)).toEqual([
      ['rsrv_ord_tp', '3'],
      ['rsrv_strt_dt', '20261207'],
      ['rsrv_end_dt', '20261211'],
      ['stex_tp', 'ND'],
      ['stk_cd', 'NVDA'],
      ['ord_qty', '2'],
      ['ord_uv', '190'],
      ['stop_pric', '195'],
      ['trde_tp', '34'],
    ]);
    expect(sell.apiId).toBe('ust21201');
    expect(() => buildUsReserveOrder({ side: 'buy', symbol: 'NVDA', exchange: 'ND', qty: '1', type: 'moc' })).toThrow(/sell-only/);
    expect(() => buildUsReserveOrder({ side: 'buy', symbol: 'NVDA', exchange: 'ND', qty: '1', price: '1', kind: '2' })).toThrow(/--start and --end/);
    expect(buildUsReserveCancel({ symbol: 'NVDA', exchange: 'ND', reservationNo: '25', date: '20260511' })).toEqual({
      apiId: 'ust21203',
      params: { rsrv_dt: '20260511', rsrv_ord_no: '25', stex_tp: 'ND', stk_cd: 'NVDA' },
    });
  });
});

describe('kiwoom chart request variants', () => {
  it('--regular uses the 정규장 chart TRs (ka11079-ka11094) with result_list', () => {
    expect(buildCandleRequest({ symbol: '005930', interval: '1d', baseDate: '20261204', regular: true })).toEqual({
      apiId: 'ka11081',
      params: { stk_cd: '005930', base_dt: '20261204', upd_stkpc_tp: '1' },
      listKey: 'result_list',
      timeKey: 'dt',
    });
    expect(buildCandleRequest({ symbol: '005930', interval: '1t', regular: true }).apiId).toBe('ka11079');
    expect(buildCandleRequest({ symbol: '005930', interval: '1m', regular: true }).apiId).toBe('ka11080');
    expect(buildCandleRequest({ symbol: '005930', interval: '1w', regular: true }).apiId).toBe('ka11082');
    expect(buildCandleRequest({ symbol: '005930', interval: '1M', regular: true }).apiId).toBe('ka11083');
    expect(buildCandleRequest({ symbol: '005930', interval: '1y', regular: true }).apiId).toBe('ka11094');
  });

  it('US tick/minute scopes follow usa06010/usa06011', () => {
    expect(buildUsCandleRequest({ symbol: 'NVDA', exchange: 'ND', interval: '120t' }).params.tic_scope).toBe('120');
    expect(buildUsCandleRequest({ symbol: 'NVDA', exchange: 'ND', interval: '40m' }).params.tic_scope).toBe('40');
    expect(() => buildUsCandleRequest({ symbol: 'NVDA', exchange: 'ND', interval: '45m' })).toThrow(/US minute scope/);
    expect(() => buildUsCandleRequest({ symbol: 'NVDA', exchange: 'ND', interval: '2t' })).toThrow(/US tick scope/);
  });
});
