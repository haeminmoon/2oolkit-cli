import { createHmac } from 'crypto';
import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExchangeError } from '../../../core/errors';
import { assertBotStatus, snakeCase, toNativeBotParams } from '../bot';
import { BybitClient } from '../client';
import {
  buildDcaCreate,
  buildFuturesComboCreate,
  buildFuturesComboLimit,
  buildFuturesGridCreate,
  buildFuturesGridValidate,
  buildFuturesMartingaleCreate,
  buildFuturesMartingaleLimit,
  buildSpotGridCreate,
  buildSpotGridValidate,
  inferTpSlType,
  parseComboInterval,
  parseComboSymbols,
  parseDcaPairs,
  parseFrequency,
  parseGridMode,
  registerBot,
} from '../commands/bot';

function mockFetch(result: unknown = { status_code: 0 }) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ retCode: 0, retMsg: 'OK', result, retExtInfo: {}, time: 1 }), { status: 200 });
    }),
  );
  return calls;
}

const client = () => new BybitClient({ apiKey: 'k', secretKey: 'test-secret' }, { recvWindow: 5000 });

/** Runs a CLI line (without --yes) and returns the printed dry-run JSON. */
async function dryRun(argv: string[]): Promise<any> {
  const program = new Command('x');
  program.exitOverride();
  registerBot(program);
  const out: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((s) => void out.push(String(s)));
  try {
    await program.parseAsync(['node', 'x', 'bot', ...argv, '--json']);
  } finally {
    spy.mockRestore();
  }
  return JSON.parse(out.join('\n'));
}

describe('bybit bot client', () => {
  afterEach(() => vi.unstubAllGlobals());

  const grid = { symbol: 'BTCUSDT', gridMode: 2 as const, minPrice: '50000', maxPrice: '60000', cellNumber: 10, leverage: '5', gridType: 1 as const };
  const combo = {
    leverage: '3',
    initMargin: '1000',
    adjustPositionMode: 1 as const,
    adjustPositionTimeInterval: 14400,
    symbolSettings: [{ symbol: 'BTCUSDT', targetPositionPercent: '0.5', side: 1 as const }],
  };
  const mart = { symbol: 'BTCUSDT', martingaleMode: 1 as const, leverage: '5' };

  // [method, params, path, native body]
  const cases: Array<[string, any, string, Record<string, unknown>]> = [
    [
      'validateFuturesGrid',
      { ...grid, initMargin: '100', stopLossPer: '10' },
      '/v5/fgridbot/validate',
      { symbol: 'BTCUSDT', grid_mode: 2, min_price: '50000', max_price: '60000', cell_number: 10, leverage: '5', grid_type: 1, init_margin: '100', stop_loss_per: '10' },
    ],
    [
      'createFuturesGrid',
      { ...grid, totalInvestment: '1000', tpSlType: 3, takeProfitPrice: '65000', stopLossPer: '0.1', moveUpPrice: '61000' },
      '/v5/fgridbot/create',
      {
        symbol: 'BTCUSDT',
        grid_mode: 2,
        min_price: '50000',
        max_price: '60000',
        cell_number: 10,
        leverage: '5',
        grid_type: 1,
        total_investment: '1000',
        tp_sl_type: 3,
        take_profit_price: '65000',
        stop_loss_per: '0.1',
        move_up_price: '61000',
      },
    ],
    ['closeFuturesGrid', { botId: '612330315406398322' }, '/v5/fgridbot/close', { bot_id: '612330315406398322' }],
    ['getFuturesGridDetail', { botId: '1' }, '/v5/fgridbot/detail', { bot_id: '1' }],
    [
      'getFuturesComboLimit',
      { ...combo, needToSlippage: true },
      '/v5/fcombobot/getlimit',
      {
        leverage: '3',
        init_margin: '1000',
        adjust_position_mode: 1,
        adjust_position_time_interval: 14400,
        symbol_settings: [{ symbol: 'BTCUSDT', target_position_percent: '0.5', side: 1 }],
        need_to_slippage: true,
      },
    ],
    [
      'createFuturesCombo',
      { ...combo, slPercent: '0.2', tpPercent: '0.5', trailingStopPercent: '0.05' },
      '/v5/fcombobot/create',
      {
        leverage: '3',
        init_margin: '1000',
        adjust_position_mode: 1,
        adjust_position_time_interval: 14400,
        symbol_settings: [{ symbol: 'BTCUSDT', target_position_percent: '0.5', side: 1 }],
        sl_percent: '0.2',
        tp_percent: '0.5',
        trailing_stop_percent: '0.05',
      },
    ],
    ['closeFuturesCombo', { botId: '2' }, '/v5/fcombobot/close', { bot_id: '2' }],
    ['getFuturesComboDetail', { botId: '2' }, '/v5/fcombobot/detail', { bot_id: '2' }],
    [
      'getFuturesMartingaleLimit',
      { ...mart, initMargin: '100', needToSlippage: false },
      '/v5/fmartingalebot/getlimit',
      { symbol: 'BTCUSDT', martingale_mode: 1, leverage: '5', init_margin: '100', need_to_slippage: false },
    ],
    [
      'createFuturesMartingale',
      { ...mart, priceFloatPercent: '0.015', addPositionPercent: '1.1', addPositionNum: 5, initMargin: '1000', roundTpPercent: '0.03', autoCycleToggle: 1, slPercent: '0.2', entryPrice: '60000' },
      '/v5/fmartingalebot/create',
      {
        symbol: 'BTCUSDT',
        martingale_mode: 1,
        leverage: '5',
        price_float_percent: '0.015',
        add_position_percent: '1.1',
        add_position_num: 5,
        init_margin: '1000',
        round_tp_percent: '0.03',
        auto_cycle_toggle: 1,
        sl_percent: '0.2',
        entry_price: '60000',
      },
    ],
    ['closeFuturesMartingale', { botId: '3' }, '/v5/fmartingalebot/close', { bot_id: '3' }],
    ['getFuturesMartingaleDetail', { botId: '3' }, '/v5/fmartingalebot/detail', { bot_id: '3' }],
    [
      'validateSpotGrid',
      { symbol: 'MNTUSDT', cellNumber: 66, minPrice: '0.3', maxPrice: '1.2', investMode: 1, baseInvestment: '300', entryPrice: '0.4', stopLoss: '0.2', takeProfit: '1.3' },
      '/v5/grid/validate-input',
      { symbol: 'MNTUSDT', cell_number: 66, min_price: '0.3', max_price: '1.2', invest_mode: 1, base_investment: '300', entry_price: '0.4', stop_loss: '0.2', take_profit: '1.3' },
    ],
    [
      'createSpotGrid',
      { symbol: 'BTCUSDT', maxPrice: '70000', minPrice: '60000', cellNumber: 6, quoteInvestment: '500', enableTrailing: true, limitUpPrice: '80000', tsPercent: '0.05' },
      '/v5/grid/create-grid',
      { symbol: 'BTCUSDT', max_price: '70000', min_price: '60000', cell_number: 6, quote_investment: '500', enable_trailing: true, limit_up_price: '80000', ts_percent: '0.05' },
    ],
    ['closeSpotGrid', { gridId: '9', closeMode: '4' }, '/v5/grid/close-grid', { grid_id: '9', close_mode: '4' }],
    ['getSpotGridDetail', { gridId: '9' }, '/v5/grid/query-grid-detail', { grid_id: '9' }],
    [
      'createDca',
      { parameters: { frequencyInSecond: 600, quoteCoin: 'USDT', maxInvestAmount: '2000', pairs: [{ base: 'BTC', amount: '66' }] } },
      '/v5/dca/create-bot',
      { parameters: { frequency_in_second: 600, quote_coin: 'USDT', max_invest_amount: '2000', pairs: [{ base: 'BTC', amount: '66' }] } },
    ],
    ['closeDca', { botId: '612349292702654770', closeMode: '3' }, '/v5/dca/close-bot', { bot_id: '612349292702654770', close_mode: '3' }],
  ];

  it.each(cases)('%s → signed POST %s with the native snake_case body', async (method, params, path, body) => {
    const calls = mockFetch();
    await (client().bot as any)[method](params);
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(url).toBe(`https://api.bybit.com${path}`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual(body);
    const h = init.headers as Record<string, string>;
    // validate-input is documented as guest mode but rejects unsigned requests (live probe 2026-12-05): every bot call is signed
    expect(h['X-BAPI-SIGN']).toBe(createHmac('sha256', 'test-secret').update(`${h['X-BAPI-TIMESTAMP']}k5000${init.body}`).digest('hex'));
  });

  it('covers every BybitBotApi method', () => {
    const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(client().bot)).filter((m) => m !== 'constructor' && m !== 'post');
    expect(methods.sort()).toEqual(cases.map((c) => c[0]).sort());
  });

  it('inner status_code: 0 / 200 pass through unchanged, anything else throws ExchangeError', async () => {
    mockFetch({ status_code: 200, bot_id: '1', debug_msg: 'bot has already been canceled' });
    expect(await client().bot.closeFuturesGrid({ botId: '1' })).toEqual({ status_code: 200, bot_id: '1', debug_msg: 'bot has already been canceled' });
    vi.unstubAllGlobals();
    mockFetch({ status_code: 421, ban_reason_text: 'banned in your region' });
    const err = await client()
      .bot.createDca({ parameters: { frequencyInSecond: 600, quoteCoin: 'USDT', pairs: [{ base: 'BTC', amount: '1' }] } })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ExchangeError);
    expect(err.code).toBe(421);
    expect(err.message).toMatch(/banned in your region/);
    // check_code is a validation result, not an error
    expect(assertBotStatus({ status_code: 0, check_code: 'FGRID_CHECK_CODE_CELL_NUMBER_TOO_HIGH' }, '/x').check_code).toMatch(/TOO_HIGH/);
    expect(() => assertBotStatus({ status_code: 405, debug_msg: '' }, '/v5/grid/close-grid')).toThrow(/bot request failed \(\/v5\/grid\/close-grid status_code 405\)/);
    expect(assertBotStatus({} as Record<string, unknown>, '/x')).toEqual({});
  });

  it('rejects invalid params before sending', async () => {
    const calls = mockFetch();
    const b = client().bot;
    await expect(b.createFuturesGrid({ ...grid, cellNumber: 1, totalInvestment: '1' })).rejects.toThrow(/cellNumber/);
    await expect(b.createSpotGrid({ symbol: 'X', maxPrice: '2', minPrice: '1', cellNumber: 4, enableTrailing: true })).rejects.toThrow(/≥ 5/);
    await expect(b.createFuturesCombo({ ...combo, symbolSettings: [] })).rejects.toThrow(/symbolSettings/);
    await expect(b.createDca({ parameters: { frequencyInSecond: 5, quoteCoin: 'USDT', pairs: [{ base: 'BTC', amount: '1' }] } })).rejects.toThrow(/≥ 10/);
    await expect(
      b.createDca({ parameters: { frequencyInSecond: 60, quoteCoin: 'USDT', pairs: Array.from({ length: 6 }, () => ({ base: 'BTC', amount: '1' })) } }),
    ).rejects.toThrow(/1-5 pairs/);
    await expect(b.closeSpotGrid({ gridId: '', closeMode: '2' })).rejects.toThrow(/gridId/);
    await expect(b.createFuturesMartingale({ ...mart } as any)).rejects.toThrow(/priceFloatPercent/);
    expect(calls).toHaveLength(0);
  });

  it('snake_case mapping', () => {
    expect(snakeCase('adjustPositionTimeInterval')).toBe('adjust_position_time_interval');
    expect(toNativeBotParams({ a: undefined, symbolSettings: [{ targetPositionPercent: '1' }], x: null })).toEqual({ symbol_settings: [{ target_position_percent: '1' }], x: null });
  });
});

describe('bybit bot CLI', () => {
  it('parsers', () => {
    expect(parseGridMode('neutral')).toBe(1);
    expect(() => parseGridMode('up')).toThrow(/must be one of/);
    expect(parseComboInterval('4H')).toBe(14400);
    expect(parseComboInterval('28d')).toBe(2419200);
    expect(parseComboInterval('900')).toBe(900);
    expect(() => parseComboInterval('2H')).toThrow(/must be seconds/);
    expect(parseFrequency('1h')).toBe(3600);
    expect(parseFrequency('600')).toBe(600);
    expect(() => parseFrequency('5')).toThrow(/at least 10/);
    expect(parseComboSymbols('btcusdt:0.6:long,ETHUSDT:0.4:short')).toEqual([
      { symbol: 'BTCUSDT', targetPositionPercent: '0.6', side: 1 },
      { symbol: 'ETHUSDT', targetPositionPercent: '0.4', side: 2 },
    ]);
    expect(parseComboSymbols('[{"symbol":"solusdt","target_position_percent":"1","side":2}]')).toEqual([{ symbol: 'SOLUSDT', targetPositionPercent: '1', side: 2 }]);
    expect(() => parseComboSymbols('BTCUSDT')).toThrow(/SYMBOL:WEIGHT/);
    expect(parseDcaPairs('btc:10,eth:5')).toEqual([
      { base: 'BTC', amount: '10' },
      { base: 'ETH', amount: '5' },
    ]);
    expect(() => parseDcaPairs('A:1,B:1,C:1,D:1,E:1,F:1')).toThrow(/1-5/);
  });

  it('TP/SL type inference', () => {
    expect(inferTpSlType({})).toBeUndefined();
    expect(inferTpSlType({ tpPrice: '1', slPrice: '2' })).toBe(2);
    expect(inferTpSlType({ tpPercent: '0.1' })).toBe(1);
    expect(inferTpSlType({ tpPrice: '1', slPercent: '0.1' })).toBe(3);
    expect(inferTpSlType({ tpPercent: '0.1', slPrice: '1' })).toBe(4);
    expect(inferTpSlType({ tpslType: 2, tpPercent: '0.1' })).toBe(2);
    expect(() => inferTpSlType({ tpPrice: '1', tpPercent: '0.1' })).toThrow(/not both/);
  });

  it('builders', () => {
    const g = { symbol: 'btcusdt', mode: 3 as const, minPrice: '1', maxPrice: '2', cells: 5, leverage: '2', gridType: 2 as const };
    expect(buildFuturesGridCreate({ ...g, investment: '100', slPrice: '0.5' })).toEqual({
      symbol: 'BTCUSDT',
      gridMode: 3,
      minPrice: '1',
      maxPrice: '2',
      cellNumber: 5,
      leverage: '2',
      gridType: 2,
      stopLossPrice: '0.5',
      tpSlType: 2,
      totalInvestment: '100',
    });
    expect(() => buildFuturesGridCreate(g)).toThrow(/--investment/);
    expect(() => buildFuturesGridCreate({ ...g, investment: '1', moveUpPrice: '3' })).toThrow(/geometric/);
    expect(buildFuturesGridValidate({ ...g, initMargin: '50', params: { foo: 1 } })).toMatchObject({ initMargin: '50', foo: 1 });
    const c = { leverage: '2', initMargin: '100', adjustMode: 2 as const, symbols: [{ symbol: 'BTCUSDT', targetPositionPercent: '1', side: 1 as const }] };
    expect(() => buildFuturesComboCreate(c)).toThrow(/--adjust-percent/);
    expect(() => buildFuturesComboCreate({ ...c, adjustMode: 1 })).toThrow(/--adjust-interval/);
    expect(buildFuturesComboLimit({ ...c, adjustPercent: '0.05', slippage: true })).toEqual({
      leverage: '2',
      initMargin: '100',
      adjustPositionMode: 2,
      symbolSettings: c.symbols,
      adjustPositionPercent: '0.05',
      needToSlippage: true,
    });
    const m = { symbol: 'ethusdt', mode: 2 as const, leverage: '3' };
    expect(buildFuturesMartingaleLimit(m)).toEqual({ symbol: 'ETHUSDT', martingaleMode: 2, leverage: '3' });
    expect(() => buildFuturesMartingaleCreate(m)).toThrow(/--price-float-percent, --add-position-percent/);
    const s = { symbol: 'btcusdt', minPrice: '1', maxPrice: '2', cells: 5 };
    expect(() => buildSpotGridCreate(s)).toThrow(/--quote-investment/);
    expect(() => buildSpotGridCreate({ ...s, investMode: 2, quoteInvestment: '1' })).toThrow(/--base-investment/);
    expect(buildSpotGridCreate({ ...s, quoteInvestment: '10', slPrice: '0.9', tpPrice: '2.1' })).toEqual({
      symbol: 'BTCUSDT',
      maxPrice: '2',
      minPrice: '1',
      cellNumber: 5,
      quoteInvestment: '10',
      stopLossPrice: '0.9',
      takeProfitPrice: '2.1',
    });
    // validate names the same prices stop_loss / take_profit
    expect(buildSpotGridValidate({ ...s, quoteInvestment: '10', slPrice: '0.9', tpPrice: '2.1' })).toMatchObject({ stopLoss: '0.9', takeProfit: '2.1' });
    expect(buildDcaCreate({ quoteCoin: 'usdc', frequency: 600, pairs: [{ base: 'BTC', amount: '1' }] })).toEqual({
      parameters: { frequencyInSecond: 600, quoteCoin: 'USDC', pairs: [{ base: 'BTC', amount: '1' }] },
    });
  });

  it('write commands preview the native body without sending', async () => {
    const calls = mockFetch();
    expect(
      (await dryRun(['futures-grid', 'create', '-s', 'btcusdt', '--mode', 'long', '--min-price', '50000', '--max-price', '60000', '--cells', '10', '--leverage', '5', '--grid-type', 'arithmetic', '--investment', '1000', '--tp-price', '65000', '--sl-percent', '0.1']))
        .request,
    ).toEqual({
      symbol: 'BTCUSDT',
      grid_mode: 2,
      min_price: '50000',
      max_price: '60000',
      cell_number: 10,
      leverage: '5',
      grid_type: 1,
      take_profit_price: '65000',
      stop_loss_per: '0.1',
      tp_sl_type: 3,
      total_investment: '1000',
    });
    const combo = await dryRun(['futures-combo', 'create', '--leverage', '3', '--init-margin', '1000', '--adjust-mode', 'time', '--adjust-interval', '1D', '--symbols', 'BTCUSDT:1:long']);
    expect(combo.action).toBe('bot.futures-combo.create');
    expect(combo.request).toEqual({ leverage: '3', init_margin: '1000', adjust_position_mode: 1, symbol_settings: [{ symbol: 'BTCUSDT', target_position_percent: '1', side: 1 }], adjust_position_time_interval: 86400 });
    const mart = await dryRun([
      'futures-martingale', 'create', '-s', 'BTCUSDT', '--mode', 'short', '--leverage', '5', '--price-float-percent', '0.015', '--add-position-percent', '1.1',
      '--add-position-num', '5', '--init-margin', '1000', '--round-tp-percent', '0.03', '--auto-cycle', 'off',
    ]);
    expect(mart.request).toMatchObject({ martingale_mode: 2, add_position_num: 5, auto_cycle_toggle: 2, round_tp_percent: '0.03' });
    const sg = await dryRun(['spot-grid', 'create', '-s', 'BTCUSDT', '--min-price', '60000', '--max-price', '70000', '--cells', '6', '--invest-mode', 'both', '--quote-investment', '100', '--base-investment', '0.001', '--trailing']);
    expect(sg.request).toMatchObject({ invest_mode: 2, quote_investment: '100', base_investment: '0.001', enable_trailing: true, cell_number: 6 });
    expect((await dryRun(['spot-grid', 'close', '77', 'both'])).request).toEqual({ grid_id: '77', close_mode: '4' });
    expect((await dryRun(['dca', 'close', '88', 'base'])).request).toEqual({ bot_id: '88', close_mode: '2' });
    expect((await dryRun(['dca', 'create', '--quote-coin', 'usdt', '--frequency', '1d', '--pairs', 'BTC:10'])).request).toEqual({
      parameters: { frequency_in_second: 86400, quote_coin: 'USDT', pairs: [{ base: 'BTC', amount: '10' }] },
    });
    for (const kind of ['futures-grid', 'futures-combo', 'futures-martingale']) {
      const r = await dryRun([kind, 'close', '123']);
      expect(r).toMatchObject({ dryRun: true, action: `bot.${kind}.close`, request: { bot_id: '123' } });
    }
    expect(calls).toHaveLength(0);
    vi.unstubAllGlobals();
  });
});
