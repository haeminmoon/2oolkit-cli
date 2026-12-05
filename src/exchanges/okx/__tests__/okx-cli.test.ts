import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildOkxDcaOrder,
  buildOkxGridOrder,
  buildOkxOrder,
  buildOkxQuote,
  buildOkxRecurringBuy,
  buildOkxRfq,
  buildOkxSignalBot,
  buildOkxSpreadAmend,
  buildOkxSpreadOrder,
  buildOkxTransfer,
  buildWsTradeRequest,
  defaultTdMode,
  parseRecurringList,
  registerOkxCommands,
  sizeUnitNote,
} from '../commands';
import { accountArg } from '../commands/wallet';
import { instTypeOf } from '../units';
import { okxWsRoute } from '../ws';

/** CLI flag → payload mapping for the commands added/changed in the 2026-12-05 audit. */

// ─── running the CLI without --yes: the preview must print and nothing may be sent ───────
let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchSpy = vi.fn(async () => {
    throw new Error('network must not be used in these tests');
  });
  vi.stubGlobal('fetch', fetchSpy);
  for (const k of ['OKX_API_KEY', 'OKX_SECRET_KEY', 'OKX_PASSPHRASE', 'OKX_ENV', 'OKX_DEMO']) delete process.env[k];
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  process.exitCode = 0;
});

async function preview(...argv: string[]): Promise<{ dryRun?: boolean; action?: string; request?: any; note?: string; error?: string; message?: string }> {
  const program = new Command('2oolkit').exitOverride();
  registerOkxCommands(program.command('okx'));
  const out: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...a) => void out.push(a.map(String).join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a) => void out.push(a.map(String).join(' ')));
  await program.parseAsync(['node', '2oolkit', 'okx', ...argv, '--json']);
  vi.mocked(console.log).mockRestore();
  vi.mocked(console.error).mockRestore();
  expect(fetchSpy, 'a preview must not touch the network').not.toHaveBeenCalled();
  return JSON.parse(out.join('\n'));
}

describe('okx order sizing semantics (docs: Place order → sz / tgtCcy)', () => {
  const o = (over: Record<string, unknown>) => ({ instId: 'BTC-USDT', tdMode: 'cash', side: 'buy', ordType: 'market', sz: '100', ...over }) as never;
  it('explains what sz means for every product', () => {
    expect(sizeUnitNote(o({}))).toBe('sz 100 = USDT to spend (SPOT market, tgtCcy quote_ccy by default)');
    expect(sizeUnitNote(o({ side: 'sell', sz: '0.1' }))).toBe('sz 0.1 = BTC to sell (SPOT market, tgtCcy base_ccy by default)');
    expect(sizeUnitNote(o({ tgtCcy: 'base_ccy', sz: '0.1' }))).toBe('sz 0.1 = BTC to buy (SPOT market, tgtCcy base_ccy)');
    expect(sizeUnitNote(o({ side: 'sell', tgtCcy: 'quote_ccy' }))).toBe('sz 100 = USDT to receive (SPOT market, tgtCcy quote_ccy)');
    expect(sizeUnitNote(o({ tdMode: 'cross' }))).toBe('sz 100 = USDT to spend (MARGIN market buy)');
    expect(sizeUnitNote(o({ tdMode: 'isolated', side: 'sell', sz: '1' }))).toBe('sz 1 = BTC to sell (MARGIN market sell)');
    expect(sizeUnitNote(o({ ordType: 'limit', sz: '0.1' }))).toBe('sz 0.1 = BTC (SPOT limit)');
    expect(sizeUnitNote(o({ instId: 'BTC-USDT-SWAP', tdMode: 'cross', sz: '3' }))).toMatch(/^sz 3 = number of contracts \(SWAP/);
    expect(sizeUnitNote(o({ instId: 'BTC-ABOVE-DAILY-261211-1600-54000', tdMode: 'isolated', sz: '3' }))).toMatch(/contracts \(EVENTS/);
  });

  it('price is required for priced order types, with the flag named', () => {
    const f = { symbol: 'BTC-USDT', side: 'buy' as const, type: 'limit' };
    expect(() => buildOkxOrder(f, '1')).toThrow('-p/--price is required for -t limit');
    expect(() => buildOkxOrder({ ...f, type: 'post_only' }, '1')).toThrow('-p/--price');
    expect(() => buildOkxOrder({ ...f, tif: 'ioc' }, '1')).toThrow('-t limit --tif ioc');
    expect(buildOkxOrder({ ...f, price: '1' }, '1')).toMatchObject({ ordType: 'limit', px: '1' });
    expect(buildOkxOrder({ symbol: 'BTC-USD-261225-60000-C', side: 'buy', type: 'limit', pxUsd: '100' }, '1')).toMatchObject({ pxUsd: '100', tdMode: 'cross' });
    expect(buildOkxOrder({ ...f, type: 'market' }, '1')).toMatchObject({ ordType: 'market' });
  });

  it('tgtCcy only for SPOT (cash) market orders; EVENTS need an outcome and trade isolated', () => {
    expect(() => buildOkxOrder({ symbol: 'BTC-USDT-SWAP', side: 'buy', type: 'market', tgtCcy: 'base_ccy' }, '1')).toThrow('--tgt-ccy only applies to SPOT market');
    expect(() => buildOkxOrder({ symbol: 'BTC-USDT', side: 'buy', type: 'limit', price: '1', tgtCcy: 'base_ccy' }, '1')).toThrow('--tgt-ccy');
    expect(() => buildOkxOrder({ symbol: 'BTC-USDT', side: 'buy', type: 'market', tdMode: 'cross', tgtCcy: 'base_ccy' }, '1')).toThrow('MARGIN market buy is sized in quote');
    expect(buildOkxOrder({ symbol: 'BTC-USDT', side: 'buy', type: 'market', tgtCcy: 'base_ccy' }, '1')).toMatchObject({ tgtCcy: 'base_ccy', tdMode: 'cash' });
    const ev = 'BTC-ABOVE-DAILY-261211-1600-54000';
    expect(defaultTdMode(ev)).toBe('isolated');
    expect(() => buildOkxOrder({ symbol: ev, side: 'buy', type: 'limit', price: '0.4' }, '10')).toThrow('--outcome yes|no');
    expect(buildOkxOrder({ symbol: ev, side: 'buy', type: 'limit', price: '0.4', outcome: 'yes', speedBump: '1' }, '10')).toMatchObject({
      tdMode: 'isolated',
      outcome: 'yes',
      speedBump: '1',
    });
  });

  it('instTypeOf: options end in C|P, other 4+ part ids are event contracts (live formats)', () => {
    expect(instTypeOf('BTC-USD-261225-60000-C')).toBe('OPTION');
    expect(instTypeOf('BTC-USD-261225-60000-P')).toBe('OPTION');
    expect(instTypeOf('BTC-ABOVE-DAILY-261211-1600-54000')).toBe('EVENTS');
    expect(instTypeOf('BTC-UPDOWN-5MIN-261205-0505-0510')).toBe('EVENTS');
    expect(instTypeOf('XAU-UPDOWN-DAILY-2612050600-2612080600')).toBe('EVENTS');
    expect(instTypeOf('BTC-USD_UM-SWAP')).toBe('SWAP');
    expect(instTypeOf('BTC-USDT-261225')).toBe('FUTURES');
    expect(instTypeOf('BTC-USDT')).toBe('SPOT');
  });
});

describe('okx transfers', () => {
  it('type 0 needs two different accounts; master↔sub may use the same account type', () => {
    expect(() => buildOkxTransfer({ ccy: 'USDT', amt: '1', from: 'funding', to: '6' })).toThrow('--from and --to must differ');
    expect(buildOkxTransfer({ ccy: 'USDT', amt: '1', from: 'funding', to: 'funding', type: '1', subAcct: 's' })).toMatchObject({ from: '6', to: '6', type: '1' });
    expect(() => accountArg('--from')('1')).toThrow('--from must be one of: funding, trading, 6, 18');
    expect(accountArg('--to')('trading')).toBe('trading');
  });
});

describe('okx bot builders', () => {
  const grid = { instId: 'BTC-USDT', algoOrdType: 'grid', maxPx: '100000', minPx: '80000', gridNum: 10 };
  it('grid: spot needs quoteSz/baseSz; contract needs sz, direction, lever', () => {
    expect(buildOkxGridOrder({ ...grid, quoteSz: '100' })).toStrictEqual({ instId: 'BTC-USDT', algoOrdType: 'grid', maxPx: '100000', minPx: '80000', gridNum: '10', quoteSz: '100' });
    expect(() => buildOkxGridOrder(grid)).toThrow('--quote-sz and/or --base-sz');
    expect(() => buildOkxGridOrder({ ...grid, quoteSz: '1', lever: '5' })).toThrow('--lever only applies to contract_grid');
    expect(() => buildOkxGridOrder({ ...grid, maxPx: '1', minPx: '2', quoteSz: '1' })).toThrow('--max-px must be above --min-px');
    const cg = { ...grid, instId: 'BTC-USDT-SWAP', algoOrdType: 'contract_grid' };
    expect(() => buildOkxGridOrder(cg)).toThrow('contract_grid needs --sz');
    expect(() => buildOkxGridOrder({ ...cg, sz: '100', direction: 'neutral', lever: '5', basePos: true })).toThrow('--base-pos must be omitted');
    expect(buildOkxGridOrder({ ...cg, sz: '100', direction: 'long', lever: '5', basePos: true, triggerParams: { triggerAction: 'start', triggerStrategy: 'price', triggerPx: '85000' } })).toMatchObject({
      sz: '100',
      direction: 'long',
      lever: '5',
      basePos: true,
      triggerParams: [{ triggerAction: 'start', triggerStrategy: 'price', triggerPx: '85000' }],
    });
  });

  it('dca: safety-order fields once maxSafetyOrds ≥ 1; spot sends lever 1; default instant trigger', () => {
    const base = { instId: 'BTC-USDT', algoOrdType: 'spot_dca', initOrdAmt: '10', maxSafetyOrds: 0, tpPct: '0.05' };
    expect(buildOkxDcaOrder(base)).toStrictEqual({ ...base, maxSafetyOrds: '0', lever: '1', triggerParams: [{ triggerAction: 'start', triggerStrategy: 'instant' }] });
    expect(() => buildOkxDcaOrder({ ...base, maxSafetyOrds: 3 })).toThrow('--safety-ord-amt, --px-steps');
    expect(() => buildOkxDcaOrder({ ...base, algoOrdType: 'contract_dca' })).toThrow('--direction');
    expect(() => buildOkxDcaOrder({ ...base, algoOrdType: 'contract_dca', direction: 'long' })).toThrow('--lever');
  });

  it('signal bot: instIds list → array (request example), or includeAll', () => {
    expect(buildOkxSignalBot({ signalChanId: '1', lever: '10', investAmt: '100', subOrdType: '9', instIds: 'BTC-USDT-SWAP, ETH-USDT-SWAP' })).toStrictEqual({
      signalChanId: '1',
      lever: '10',
      investAmt: '100',
      subOrdType: '9',
      instIds: ['BTC-USDT-SWAP', 'ETH-USDT-SWAP'],
    });
    expect(() => buildOkxSignalBot({ signalChanId: '1' })).toThrow('--inst-ids or --include-all');
  });

  it('recurring: CCY:RATIO list or JSON, ratios sum to 1, schedule ranges', () => {
    expect(parseRecurringList('btc:0.6,ETH:0.4')).toEqual([
      { ccy: 'BTC', ratio: '0.6' },
      { ccy: 'ETH', ratio: '0.4' },
    ]);
    expect(parseRecurringList([{ ccy: 'BTC', ratio: '1', maxPx: '100000' }])).toEqual([{ ccy: 'BTC', ratio: '1', maxPx: '100000' }]);
    expect(() => parseRecurringList('BTC:0.5')).toThrow('add up to 1');
    expect(() => parseRecurringList('BTC')).toThrow('CCY:RATIO');
    const p = { stgyName: 'x', recurringList: 'BTC:1', period: 'daily', recurringTime: '9', timeZone: '8', amt: '10', investmentCcy: 'USDT', tdMode: 'cash' };
    expect(buildOkxRecurringBuy(p)).toMatchObject({ recurringList: [{ ccy: 'BTC', ratio: '1' }], period: 'daily', recurringTime: '9' });
    expect(() => buildOkxRecurringBuy({ ...p, recurringTime: '24' })).toThrow('0-23');
    expect(() => buildOkxRecurringBuy({ ...p, timeZone: '15' })).toThrow('-12…14');
    expect(() => buildOkxRecurringBuy({ ...p, period: 'monthly' })).toThrow('--recurring-day');
    expect(() => buildOkxRecurringBuy({ ...p, period: 'monthly', recurringDay: '29' })).toThrow('1-28');
    expect(() => buildOkxRecurringBuy({ ...p, period: 'hourly' })).toThrow('--recurring-hour');
  });
});

describe('okx block trading and spread builders', () => {
  it('rfq / quote legs', () => {
    expect(buildOkxRfq({ counterparties: 'DSK2, DSK3', legs: [{ instId: 'BTC-USDT-SWAP', sz: '25', side: 'buy' }], anonymous: true })).toStrictEqual({
      counterparties: ['DSK2', 'DSK3'],
      legs: [{ instId: 'BTC-USDT-SWAP', sz: '25', side: 'buy' }],
      anonymous: true,
    });
    expect(() => buildOkxRfq({ counterparties: 'A', legs: [] })).toThrow('1-15 legs');
    expect(() => buildOkxRfq({ counterparties: 'A', legs: [{ instId: 'X', sz: '1', side: 'long' }] })).toThrow('side (buy|sell)');
    expect(() => buildOkxQuote({ rfqId: '1', quoteSide: 'buy', legs: [{ instId: 'X', sz: '1', side: 'buy' }] })).toThrow('needs px');
    expect(() => buildOkxQuote({ rfqId: '1', quoteSide: 'buy', legs: [{ instId: 'X', sz: '1', side: 'buy', px: '1' }], expiresIn: 5 })).toThrow('10-120');
    expect(buildOkxQuote({ rfqId: '1', quoteSide: 'buy', legs: [{ instId: 'X', sz: '1', side: 'buy', px: '1' }], expiresIn: 30 })).toMatchObject({ expiresIn: '30' });
  });

  it('spread order / amend', () => {
    expect(() => buildOkxSpreadOrder({ sprdId: 'S', side: 'buy', ordType: 'limit', sz: '1' })).toThrow('-p/--price is required for -t limit');
    expect(buildOkxSpreadOrder({ sprdId: 'S', side: 'buy', ordType: 'market', sz: '1', px: '5' })).toStrictEqual({ sprdId: 'S', side: 'buy', ordType: 'market', sz: '1' });
    expect(() => buildOkxSpreadAmend({ newSz: '1' })).toThrow('--order-id or --client-id');
    expect(() => buildOkxSpreadAmend({ ordId: '1' })).toThrow('--new-qty and/or --new-price');
  });
});

describe('okx WebSocket trading ops and channel routing', () => {
  it('validates ops and picks the endpoint from the docs URL Path', () => {
    expect(buildWsTradeRequest('order', [{ instIdCode: 1, side: 'buy' }])).toMatchObject({ op: 'order', endpoint: 'private' });
    expect(buildWsTradeRequest('sprd-order', [{ sprdId: 'S' }], '1700000000000')).toMatchObject({ op: 'sprd-order', endpoint: 'business', expTime: '1700000000000' });
    expect(() => buildWsTradeRequest('place', [{}])).toThrow('op must be one of');
    expect(() => buildWsTradeRequest('order', [{ side: 'buy' }])).toThrow('instIdCode');
    expect(() => buildWsTradeRequest('order', [{ instIdCode: 1 }, { instIdCode: 2 }])).toThrow('exactly one');
    expect(() => buildWsTradeRequest('batch-orders', Array.from({ length: 21 }, () => ({ instIdCode: 1 })))).toThrow('at most 20');
    expect(() => buildWsTradeRequest('mass-cancel', [{ instType: 'SWAP', instFamily: 'BTC-USD' }])).toThrow('OPTION');
  });

  it('routes the bot / block / spread channels', () => {
    expect(okxWsRoute('grid-orders-spot')).toEqual({ endpoint: 'business', login: true });
    expect(okxWsRoute('algo-recurring-buy')).toEqual({ endpoint: 'business', login: true });
    expect(okxWsRoute('rfqs')).toEqual({ endpoint: 'business', login: true });
    expect(okxWsRoute('sprd-orders')).toEqual({ endpoint: 'business', login: true });
    expect(okxWsRoute('block-tickers')).toEqual({ endpoint: 'business', login: false });
    expect(okxWsRoute('public-struc-block-trades')).toEqual({ endpoint: 'business', login: false });
    expect(okxWsRoute('sprd-books5')).toEqual({ endpoint: 'business', login: false });
    expect(okxWsRoute('sprd-candle1D')).toEqual({ endpoint: 'business', login: false });
    expect(okxWsRoute('event-contract-markets')).toEqual({ endpoint: 'public', login: false });
    expect(okxWsRoute('adl-warning')).toEqual({ endpoint: 'public', login: false });
  });
});

describe('okx CLI previews (no --yes: payload printed, nothing sent)', () => {
  it('order place: limit spot + unit note', async () => {
    const r = await preview('order', 'place', '-s', 'BTC-USDT', '--side', 'buy', '-t', 'limit', '-q', '0.001', '-p', '50000');
    expect(r).toMatchObject({ dryRun: true, action: 'order.place', request: { instId: 'BTC-USDT', tdMode: 'cash', side: 'buy', ordType: 'limit', sz: '0.001', px: '50000' } });
    expect(r.note).toContain('sz 0.001 = BTC (SPOT limit)');
  });

  it('order place: market buy without --price explains the quote-sized default', async () => {
    const r = await preview('order', 'place', '-s', 'BTC-USDT', '--side', 'buy', '-t', 'market', '-q', '100');
    expect(r.request).toStrictEqual({ instId: 'BTC-USDT', tdMode: 'cash', side: 'buy', ordType: 'market', sz: '100' });
    expect(r.note).toContain('USDT to spend');
  });

  it('order place: limit without price fails with the flag name (exit 1, nothing sent)', async () => {
    const r = await preview('order', 'place', '-s', 'BTC-USDT-SWAP', '--side', 'buy', '-t', 'limit', '-q', '1');
    expect(r.message).toContain('-p/--price is required for -t limit');
  });

  it('order amend: option / RPI / speed-bump fields', async () => {
    const r = await preview('order', 'amend', '-s', 'BTC-USD-261225-60000-C', '--order-id', '1', '--new-px-vol', '0.55', '--rpi-taker-access');
    expect(r.request).toStrictEqual({ instId: 'BTC-USD-261225-60000-C', ordId: '1', newPxVol: '0.55', rpiTakerAccess: true });
  });

  it('order mass-cancel', async () => {
    expect((await preview('order', 'mass-cancel', '--inst-family', 'BTC-USD', '--lock-interval', '500')).request).toStrictEqual({ instType: 'OPTION', instFamily: 'BTC-USD', lockInterval: '500' });
  });

  it('grid place (contract grid)', async () => {
    const r = await preview('grid', 'place', '-s', 'BTC-USDT-SWAP', '-t', 'contract_grid', '--max-px', '100000', '--min-px', '80000', '--grid-num', '20', '--sz', '200', '--direction', 'long', '--lever', '5', '--base-pos', 'true');
    expect(r.request).toStrictEqual({ instId: 'BTC-USDT-SWAP', algoOrdType: 'contract_grid', maxPx: '100000', minPx: '80000', gridNum: '20', sz: '200', direction: 'long', lever: '5', basePos: true });
  });

  it('grid stop sends a one-element array; close-position market', async () => {
    expect((await preview('grid', 'stop', '42', '-s', 'BTC-USDT', '-t', 'grid', '--stop-type', '2')).request).toStrictEqual({ algoId: '42', instId: 'BTC-USDT', algoOrdType: 'grid', stopType: '2' });
    expect((await preview('grid', 'close-position', '42', '--market')).request).toStrictEqual({ algoId: '42', mktClose: true });
    expect((await preview('grid', 'close-position', '42', '-q', '2', '-p', '90000')).request).toStrictEqual({ algoId: '42', mktClose: false, sz: '2', px: '90000' });
  });

  it('dca / signal / recurring', async () => {
    expect((await preview('dca', 'margin', 'add', '7', '10')).request).toStrictEqual({ type: 'add', algoId: '7', amt: '10' });
    expect((await preview('dca', 'set-reinvest', '7', 'false')).request).toStrictEqual({ algoId: '7', algoOrdType: 'contract_dca', allowReinvest: false });
    expect((await preview('signal', 'set-instruments', '7', '--include-all')).request).toStrictEqual({ algoId: '7', instIds: [], includeAll: true });
    expect((await preview('signal', 'sub-order', '7', '-s', 'BTC-USDT-SWAP', '--side', 'sell', '-t', 'market', '-q', '3', '--reduce-only')).request).toStrictEqual({
      algoId: '7',
      instId: 'BTC-USDT-SWAP',
      side: 'sell',
      ordType: 'market',
      sz: '3',
      reduceOnly: true,
    });
    const r = await preview(
      'recurring',
      'place',
      '--stgy-name',
      'dca',
      '--recurring-list',
      '[{"ccy":"BTC","ratio":"1","maxPx":"100000"}]',
      '--period',
      'weekly',
      '--recurring-day',
      '1',
      '--recurring-time',
      '9',
      '--time-zone',
      '9',
      '--amt',
      '50',
      '--investment-ccy',
      'USDT',
      '--td-mode',
      'cash',
      '--source',
      '1,2',
    );
    expect(r.request).toMatchObject({ recurringList: [{ ccy: 'BTC', ratio: '1', maxPx: '100000' }], period: 'weekly', recurringDay: '1', source: ['1', '2'] });
  });

  it('rfq cancel: one id → cancel-rfq, several → cancel-batch-rfqs', async () => {
    expect((await preview('rfq', 'cancel', '--rfq-id', '1')).request).toStrictEqual({ rfqId: '1' });
    expect((await preview('rfq', 'cancel', '--rfq-id', '1,2', '--client-id', 'c3')).request).toStrictEqual({ rfqIds: ['1', '2'], clRfqIds: ['c3'] });
    expect((await preview('rfq', 'cancel-all-after', '30')).request).toStrictEqual({ timeOut: '30' });
  });

  it('spread place / account move-positions / convert repay / mmp', async () => {
    expect((await preview('spread', 'place', '-s', 'BTC-USDT_BTC-USDT-SWAP', '--side', 'buy', '-t', 'limit', '-q', '0.01', '-p', '-25.5')).request).toStrictEqual({
      sprdId: 'BTC-USDT_BTC-USDT-SWAP',
      side: 'buy',
      ordType: 'limit',
      sz: '0.01',
      px: '-25.5',
    });
    const legs = '[{"from":{"posId":"1","sz":"2","side":"sell"}}]';
    expect((await preview('account', 'move-positions', '--from-acct', '0', '--to-acct', 'sub1', '--legs', legs, '--client-id', 'mv1')).request).toStrictEqual({
      fromAcct: '0',
      toAcct: 'sub1',
      legs: [{ from: { posId: '1', sz: '2', side: 'sell' } }],
      clientId: 'mv1',
    });
    expect((await preview('convert', 'repay', '--debt-ccy', 'ETH,BTC', '--repay-ccy', 'USDT')).request).toStrictEqual({ debtCcy: ['ETH', 'BTC'], repayCcy: 'USDT' });
    expect((await preview('convert', 'repay-v2', '--debt-ccy', 'USDT', '--repay-ccy-list', 'USDC,BTC')).request).toStrictEqual({ debtCcy: 'USDT', repayCcyList: ['USDC', 'BTC'] });
    expect((await preview('account', 'mmp-config', 'BTC-USD', '--time-interval', '5000', '--frozen-interval', '0', '--qty-limit', '100')).request).toStrictEqual({
      instFamily: 'BTC-USD',
      timeInterval: '5000',
      frozenInterval: '0',
      qtyLimit: '100',
    });
  });

  it('ws-trade previews the frame without opening a socket', async () => {
    const r = await preview('ws-trade', 'cancel-order', '--args', '{"instIdCode":10459,"ordId":"1"}');
    expect(r).toMatchObject({ action: 'ws-trade.cancel-order', request: { endpoint: '/ws/v5/private', op: 'cancel-order', args: [{ instIdCode: 10459, ordId: '1' }] } });
  });

  it('wallet transfer --from validation message names the choices', async () => {
    const program = new Command('2oolkit').exitOverride();
    program.configureOutput({ writeErr: () => undefined, writeOut: () => undefined });
    registerOkxCommands(program.command('okx'));
    await expect(program.parseAsync(['node', '2oolkit', 'okx', 'wallet', 'transfer', '--ccy', 'USDT', '--amt', '1', '--from', '1', '--to', 'trading'])).rejects.toThrow(
      '--from must be one of: funding, trading, 6, 18',
    );
  });
});
