import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Command } from 'commander';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerBinanceCommands } from '../commands';
import { checkAlgoOrder, checkBatch, checkFuturesOrder } from '../commands/derivatives';
import { collectParams, scopedCredentials, type P } from '../commands/shared';
import { checkMovePositions } from '../commands/wallet';
import { wsApiMethodRows } from '../commands/wsapi';
import { checkSpotOrder, legOpts } from '../commands/spot';
import { productForPath } from '../commands/stream';
import { marketStreamTargets, normalizeStreamName, umStreamRoute, userStreamUrl } from '../stream';

// Never read the real ~/.2oolkit during tests.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'binance-test-'));
const saved = { home: process.env.TOOLKIT_HOME };
beforeAll(() => {
  process.env.TOOLKIT_HOME = home;
});
afterAll(() => {
  process.env.TOOLKIT_HOME = saved.home;
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a process that was just stopped may hold its folder a moment longer (Windows)
});

let out: string[] = [];
let err: string[] = [];
beforeEach(() => {
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void err.push(a.join(' ')));
  process.exitCode = undefined;
});

/** Run `2oolkit binance <args>` in-process and return the parsed --json dry-run preview. */
async function dryRun(args: string[]) {
  out = [];
  err = [];
  const program = new Command('2oolkit').exitOverride();
  registerBinanceCommands(program.command('binance'));
  await program.parseAsync(['node', '2oolkit', 'binance', ...args, '--json']);
  const code = process.exitCode;
  process.exitCode = undefined;
  if (code) throw new Error(err.join('\n'));
  return JSON.parse(out.join('\n')) as { dryRun: boolean; action: string; note?: string; request: { endpoint: string; params: Record<string, unknown> } & Record<string, unknown> };
}

describe('binance CLI → native payload (dry run, nothing sent)', () => {
  it('spot order create maps flags and normalizes enums/symbols', async () => {
    const r = await dryRun(['spot', 'order', 'create', '-s', 'btcusdt', '--side', 'buy', '-t', 'limit', '-q', '0.01', '-p', '50000', '--tif', 'gtc', '--client-id', 'abc', '--stp', 'expire-maker']);
    expect(r.dryRun).toBe(true);
    expect(r.action).toBe('spot.order.create');
    expect(r.request.endpoint).toBe('POST /api/v3/order');
    expect(r.request.params).toEqual({ symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', timeInForce: 'GTC', quantity: '0.01', price: '50000', newClientOrderId: 'abc', selfTradePreventionMode: 'EXPIRE_MAKER' });
  });

  it('spot --test switches endpoint and stop types use --trigger-price → stopPrice', async () => {
    const r = await dryRun(['spot', 'order', 'create', '-s', 'BTCUSDT', '--side', 'sell', '-t', 'stop-loss-limit', '-q', '1', '-p', '59000', '--trigger-price', '60000', '--tif', 'GTC', '--test']);
    expect(r.request.endpoint).toBe('POST /api/v3/order/test');
    expect(r.request.params).toMatchObject({ type: 'STOP_LOSS_LIMIT', stopPrice: '60000', price: '59000' });
    expect(r.request.params._test).toBeUndefined();
  });

  it('spot OCO leg flags map to above*/below* params', async () => {
    const r = await dryRun(['spot', 'orderlist', 'oco', '-s', 'BTCUSDT', '--side', 'sell', '-q', '1', '--above-type', 'limit-maker', '--above-price', '70000', '--below-type', 'stop-loss', '--below-trigger-price', '60000']);
    expect(r.request.endpoint).toBe('POST /api/v3/orderList/oco');
    expect(r.request.params).toEqual({ symbol: 'BTCUSDT', side: 'SELL', quantity: '1', aboveType: 'LIMIT_MAKER', abovePrice: '70000', belowType: 'STOP_LOSS', belowStopPrice: '60000' });
  });

  it('spot OTOCO working/pending legs', async () => {
    const r = await dryRun([
      'spot', 'orderlist', 'otoco', '-s', 'BTCUSDT', '--working-type', 'limit', '--working-side', 'buy', '--working-price', '50000', '--working-qty', '1', '--working-tif', 'gtc',
      '--pending-side', 'sell', '--pending-qty', '1', '--pending-above-type', 'limit-maker', '--pending-above-price', '55000', '--pending-below-type', 'stop-loss', '--pending-below-trigger-price', '48000',
    ]);
    expect(r.request.params).toMatchObject({
      workingType: 'LIMIT', workingSide: 'BUY', workingPrice: '50000', workingQuantity: '1', workingTimeInForce: 'GTC',
      pendingSide: 'SELL', pendingQuantity: '1', pendingAboveType: 'LIMIT_MAKER', pendingAbovePrice: '55000', pendingBelowType: 'STOP_LOSS', pendingBelowStopPrice: '48000',
    });
  });

  it('spot cancel-replace and amend', async () => {
    const r = await dryRun(['spot', 'order', 'cancel-replace', '-s', 'BTCUSDT', '--side', 'buy', '-t', 'limit', '-q', '1', '-p', '1', '--tif', 'gtc', '--mode', 'allow-failure', '--cancel-order-id', '42']);
    expect(r.request.params).toMatchObject({ cancelReplaceMode: 'ALLOW_FAILURE', cancelOrderId: 42 });
    const a = await dryRun(['spot', 'order', 'amend', '-s', 'BTCUSDT', '--order-id', '42', '-q', '0.5']);
    expect(a.request).toEqual({ endpoint: 'PUT /api/v3/order/amend/keepPriority', params: { symbol: 'BTCUSDT', orderId: 42, newQty: '0.5' } });
  });

  it('futures LIMIT order with reduce-only and GTD time', async () => {
    const r = await dryRun(['futures', 'order', 'create', '-s', 'ethusdt', '--side', 'sell', '-t', 'limit', '-q', '0.1', '-p', '4000', '--tif', 'gtd', '--gtd', '1800000000', '--reduce-only', '--position-side', 'both']);
    expect(r.request.endpoint).toBe('POST /fapi/v1/order');
    expect(r.request.params).toEqual({ symbol: 'ETHUSDT', side: 'SELL', type: 'LIMIT', quantity: '0.1', price: '4000', timeInForce: 'GTD', positionSide: 'BOTH', reduceOnly: 'true', goodTillDate: 1800000000000 });
  });

  it('futures algo order: trailing stop', async () => {
    const r = await dryRun(['futures', 'order', 'algo-create', '-s', 'BTCUSDT', '--side', 'sell', '-t', 'trailing-stop-market', '-q', '0.01', '--callback-rate', '1.5', '--activate-price', '70000', '--working-type', 'mark-price']);
    expect(r.request.endpoint).toBe('POST /fapi/v1/algoOrder');
    expect(r.request.params).toEqual({ symbol: 'BTCUSDT', side: 'SELL', type: 'TRAILING_STOP_MARKET', quantity: '0.01', workingType: 'MARK_PRICE', activatePrice: '70000', callbackRate: '1.5', algoType: 'CONDITIONAL' });
  });

  it('futures position commands', async () => {
    expect((await dryRun(['futures', 'position', 'leverage', '-s', 'BTCUSDT', '-l', '20'])).request).toEqual({ endpoint: 'POST /fapi/v1/leverage', params: { symbol: 'BTCUSDT', leverage: 20 } });
    expect((await dryRun(['futures', 'position', 'margin-type', '-s', 'BTCUSDT', '-m', 'isolated'])).request.params).toEqual({ symbol: 'BTCUSDT', marginType: 'ISOLATED' });
    expect((await dryRun(['futures', 'position', 'margin', 'reduce', '-s', 'BTCUSDT', '-a', '12.5'])).request.params).toEqual({ symbol: 'BTCUSDT', amount: '12.5', type: 2 });
    expect((await dryRun(['futures', 'account', 'set-position-mode', 'hedge'])).request.params).toEqual({ dualSidePosition: 'true' });
  });

  it('futures batch and cancel-batch', async () => {
    const orders = '[{"symbol":"BTCUSDT","side":"BUY","type":"LIMIT","quantity":"0.01","price":"50000","timeInForce":"GTC"}]';
    const r = await dryRun(['futures', 'order', 'batch', '--orders', orders]);
    expect(r.request.params.batchOrders).toEqual(JSON.parse(orders));
    const c = await dryRun(['coinm', 'order', 'cancel-batch', '-s', 'btcusd_perp', '--order-ids', '1,2,3']);
    expect(c.request).toEqual({ endpoint: 'DELETE /dapi/v1/batchOrders', params: { symbol: 'BTCUSD_PERP', orderIdList: [1, 2, 3] } });
  });

  it('coinm accepts stop types on the plain endpoint and countdown cancel-all', async () => {
    const r = await dryRun(['coinm', 'order', 'create', '-s', 'BTCUSD_PERP', '--side', 'buy', '-t', 'stop-market', '--trigger-price', '40000', '--close-position']);
    expect(r.request.params).toEqual({ symbol: 'BTCUSD_PERP', side: 'BUY', type: 'STOP_MARKET', stopPrice: '40000', closePosition: 'true' });
    const c = await dryRun(['coinm', 'order', 'countdown-cancel-all', '-s', 'BTCUSD_PERP', '--countdown', '120000']);
    expect(c.request.endpoint).toBe('POST /dapi/v1/countdownCancelAll');
  });

  it('wallet withdraw / transfer and sub-account transfer', async () => {
    const w = await dryRun(['wallet', 'withdraw', '-c', 'usdt', '--address', 'TXabc', '--amount', '25', '-n', 'TRX']);
    expect(w.request).toEqual({ endpoint: 'POST /sapi/v1/capital/withdraw/apply', params: { coin: 'USDT', address: 'TXabc', amount: '25', network: 'TRX' } });
    const t = await dryRun(['wallet', 'transfer', '--type', 'main-umfuture', '-a', 'usdt', '--amount', '100']);
    expect(t.request.params).toEqual({ type: 'MAIN_UMFUTURE', asset: 'USDT', amount: '100' });
    const s = await dryRun(['subaccount', 'transfer', '--to-email', 'sub@x.io', '--from-type', 'spot', '--to-type', 'usdt-future', '-a', 'USDT', '--amount', '5']);
    expect(s.request.params).toEqual({ toEmail: 'sub@x.io', fromAccountType: 'SPOT', toAccountType: 'USDT_FUTURE', asset: 'USDT', amount: '5' });
    const d = await dryRun(['wallet', 'dust-transfer', 'ada,doge']);
    expect(d.request.params).toEqual({ asset: 'ADA,DOGE' });
  });

  it('--extra merges native params; raw previews non-GET', async () => {
    const r = await dryRun(['spot', 'order', 'cancel-all', '-s', 'BTCUSDT', '--extra', '{"recvWindow":2000}']);
    expect(r.request.params).toEqual({ symbol: 'BTCUSDT', recvWindow: 2000 });
    const eapi = await dryRun(['raw', 'POST', '/eapi/v1/order', '--params', '{"symbol":"BTC-261225-85000-C"}', '--private']);
    expect(eapi.request).toMatchObject({ method: 'POST', path: '/eapi/v1/order', security: 'SIGNED' });
    const raw = await dryRun(['raw', 'POST', '/fapi/v1/leverage', '--params', '{"symbol":"BTCUSDT","leverage":5}', '--private']);
    expect(raw.request).toEqual({ method: 'POST', path: '/fapi/v1/leverage', security: 'SIGNED', params: { symbol: 'BTCUSDT', leverage: 5 } });
  });

  it('validation errors exit 1 before anything is sent', async () => {
    await expect(dryRun(['spot', 'order', 'create', '-s', 'BTCUSDT', '--side', 'buy', '-t', 'limit', '-q', '1'])).rejects.toThrow(/timeInForce|price/);
    await expect(dryRun(['futures', 'order', 'create', '-s', 'BTCUSDT', '--side', 'buy', '-t', 'limit', '-q', '1', '-p', '1', '--tif', 'nope'])).rejects.toThrow(/--tif must be one of/);
    await expect(dryRun(['futures', 'order', 'create', '-s', 'BTCUSDT', '--side', 'buy', '-t', 'stop-market', '-q', '1'])).rejects.toThrow();
    await expect(dryRun(['spot', 'order', 'create', '-s', 'BTCUSDT', '--side', 'buy', '-t', 'market', '-q', 'abc'])).rejects.toThrow(/decimal/);
  });
});

describe('binance option mapping and validation', () => {
  it('collectParams follows spec order and kinds', () => {
    const specs: P[] = [
      { f: '-s, --symbol <s>', k: 'sym', d: '' },
      { f: '--start <t>', n: 'startTime', k: 'time', d: '' },
      { f: '--ids <l>', n: 'orderIdList', k: 'ints', d: '' },
      { f: '--flag', n: 'reduceOnly', k: 'flag', d: '' },
      { f: '--b <v>', n: 'b', k: 'bool', d: '' },
      { f: '--csv <v>', n: 'asset', k: 'csv', d: '' },
    ];
    expect(collectParams({ symbol: 'btcusdt', start: '2026-01-01T00:00:00Z', ids: '1, 2', flag: true, b: 'TRUE', csv: 'a, b' }, specs)).toEqual({
      symbol: 'BTCUSDT', startTime: 1767225600000, orderIdList: [1, 2], reduceOnly: 'true', b: 'true', asset: 'a,b',
    });
  });

  it('spot order mandatory params per type', () => {
    expect(() => checkSpotOrder({ type: 'MARKET' })).toThrow(/quantity/);
    expect(() => checkSpotOrder({ type: 'MARKET', quoteOrderQty: '10' })).not.toThrow();
    expect(() => checkSpotOrder({ type: 'STOP_LOSS', quantity: '1' })).toThrow(/stopPrice/);
    expect(() => checkSpotOrder({ type: 'STOP_LOSS', quantity: '1', trailingDelta: 100 })).not.toThrow();
    expect(() => checkSpotOrder({ type: 'LIMIT_MAKER', quantity: '1' })).toThrow(/price/);
    expect(() => checkSpotOrder({ type: 'LIMIT', quantity: '1', timeInForce: 'GTC', pegPriceType: 'PRIMARY_PEG' })).not.toThrow();
  });

  it('futures order rules', () => {
    expect(() => checkFuturesOrder('futures', { type: 'STOP_MARKET' })).toThrow(/algo/);
    expect(() => checkFuturesOrder('coinm', { type: 'STOP_MARKET', stopPrice: '1' })).not.toThrow();
    expect(() => checkFuturesOrder('futures', { type: 'LIMIT', quantity: '1', timeInForce: 'GTC', priceMatch: 'QUEUE' })).not.toThrow();
    expect(() => checkFuturesOrder('futures', { type: 'LIMIT', quantity: '1', price: '1', timeInForce: 'GTD' })).toThrow(/goodTillDate/);
    expect(() => checkAlgoOrder({ type: 'STOP_MARKET', triggerPrice: '1', closePosition: 'true', quantity: '1' })).toThrow(/close-position/);
    expect(() => checkAlgoOrder({ type: 'STOP', triggerPrice: '1', quantity: '1' })).toThrow(/price/);
    expect(() => checkBatch({ batchOrders: new Array(6).fill({}) })).toThrow(/at most 5/);
  });

  it('leg option names', () => {
    const legs = legOpts('pendingAbove', 'pending-above', ['StopPrice', 'Type'], ['LIMIT_MAKER'], ['Type']);
    expect(legs.map((l) => [l.f, l.n, l.req])).toEqual([
      ['--pending-above-trigger-price <price>', 'pendingAboveStopPrice', false],
      ['--pending-above-type <type>', 'pendingAboveType', true],
    ]);
  });
});

describe('binance streams', () => {
  it('normalizes stream names', () => {
    expect(normalizeStreamName('BTCUSDT@kline_1M')).toBe('btcusdt@kline_1M');
    expect(normalizeStreamName('!miniTicker@arr')).toBe('!miniTicker@arr');
  });

  it('routes USDⓈ-M streams to /public or /market', () => {
    expect(umStreamRoute('btcusdt@depth5@100ms')).toBe('public');
    expect(umStreamRoute('!bookTicker')).toBe('public');
    expect(umStreamRoute('btcusdt@rpiDepth@500ms')).toBe('public');
    expect(umStreamRoute('btcusdt@markPrice@1s')).toBe('market');
    expect(umStreamRoute('!forceOrder@arr')).toBe('market');
    const t = marketStreamTargets('futures', ['BTCUSDT@markPrice', 'btcusdt@depth@100ms', 'ethusdt@aggTrade']);
    expect(t).toEqual([
      { url: 'wss://fstream.binance.com/public/stream?streams=btcusdt@depth@100ms', streams: ['btcusdt@depth@100ms'] },
      { url: 'wss://fstream.binance.com/market/stream?streams=btcusdt@markPrice/ethusdt@aggTrade', streams: ['btcusdt@markPrice', 'ethusdt@aggTrade'] },
    ]);
  });

  it('spot/coinm combined URLs and testnet hosts', () => {
    expect(marketStreamTargets('spot', ['btcusdt@trade', 'ethusdt@trade'])[0].url).toBe('wss://stream.binance.com:9443/stream?streams=btcusdt@trade/ethusdt@trade');
    expect(marketStreamTargets('coinm', ['btcusd_perp@markPrice'], 'testnet')[0].url).toBe('wss://demo-dstream.binance.com/stream?streams=btcusd_perp@markPrice');
    expect(marketStreamTargets('spot', ['btcusdt@trade'], 'testnet')[0].url).toBe('wss://stream.testnet.binance.vision/stream?streams=btcusdt@trade');
  });

  it('user data stream URLs', () => {
    expect(userStreamUrl('futures', 'KEY')).toBe('wss://fstream.binance.com/private/ws/KEY');
    expect(userStreamUrl('futures', 'KEY', 'prod', ['ORDER_TRADE_UPDATE', 'ACCOUNT_UPDATE'])).toBe('wss://fstream.binance.com/private/ws?listenKey=KEY&events=ORDER_TRADE_UPDATE/ACCOUNT_UPDATE');
    expect(userStreamUrl('coinm', 'KEY')).toBe('wss://dstream.binance.com/ws/KEY');
  });

  it('raw picks the host from the path', () => {
    expect(productForPath('/api/v3/ticker/price')).toBe('spot');
    expect(productForPath('/sapi/v1/system/status')).toBe('spot');
    expect(productForPath('/fapi/v1/premiumIndex')).toBe('futures');
    expect(productForPath('/dapi/v1/premiumIndex')).toBe('coinm');
    expect(productForPath('/futures/data/basis', 'coinm')).toBe('coinm');
    expect(productForPath('/eapi/v1/mark')).toBe('options');
    expect(productForPath('/papi/v1/ping')).toBe('pm');
    expect(() => productForPath('/foo')).toThrow();
  });
});

describe('binance CLI: commands added in the audit', () => {
  it('travel-rule withdraw: questionnaire validated and sent as compact JSON', async () => {
    const r = await dryRun(['wallet', 'travel-rule', 'withdraw', '-c', 'usdt', '--address', 'T1', '--amount', '5', '--questionnaire', '{ "isAddressOwner": 1 }', '-n', 'TRX']);
    expect(r.request).toEqual({ endpoint: 'POST /sapi/v1/localentity/withdraw/apply', params: { coin: 'USDT', address: 'T1', amount: '5', questionnaire: '{"isAddressOwner":1}', network: 'TRX' } });
    await expect(dryRun(['wallet', 'travel-rule', 'withdraw', '-c', 'usdt', '--address', 'T1', '--amount', '5', '--questionnaire', '{bad', '-n', 'TRX'])).rejects.toThrow(/questionnaire must be valid JSON/);
  });

  it('a withdrawal names its network: without one Binance would pick the default network of the coin', async () => {
    // made-up destination and ids
    const base = ['-c', 'usdt', '--address', 'TXabc', '--amount', '25'];
    await expect(dryRun(['wallet', 'withdraw', ...base])).rejects.toThrow(/--network is required for a withdrawal/);
    await expect(dryRun(['wallet', 'withdraw', ...base, '-n', ' '])).rejects.toThrow(/--network is required/);
    await expect(dryRun(['wallet', 'travel-rule', 'withdraw', ...base, '--questionnaire', '{}'])).rejects.toThrow(/--network is required/);
    await expect(dryRun(['wallet', 'travel-rule', 'broker-withdraw', ...base, '--withdraw-order-id', 'w1', '--questionnaire', '{}', '--originator-pii', '{}'])).rejects.toThrow(/--network is required/);
    const shown = await dryRun(['wallet', 'withdraw', ...base, '-n', 'TRX']);
    expect(shown.note).toBe('withdraws 25 USDT to TXabc on network TRX — check that the address is on that network');
    const broker = await dryRun(['wallet', 'travel-rule', 'broker-withdraw', ...base, '--withdraw-order-id', 'w1', '--questionnaire', '{}', '--originator-pii', '{}', '-n', 'BSC']);
    expect(broker.note).toMatch(/on network BSC/);
  });

  it('an order id beyond 2^53 is passed digit for digit, in every product', async () => {
    // 4611875134427365377 is the options order id of the API docs; as a number it would become …365400
    const big = '4611875134427365377';
    const spotCancel = await dryRun(['spot', 'order', 'cancel', '-s', 'BTCUSDT', '--order-id', big]);
    expect(spotCancel.request.params.orderId).toBe(big);
    const small = await dryRun(['spot', 'order', 'cancel', '-s', 'BTCUSDT', '--order-id', '12345']);
    expect(small.request.params.orderId).toBe(12345); // a number while a number holds it
    for (const notAnInteger of ['1e3', '0x10', '12.5', '12abc', '']) {
      await expect(dryRun(['spot', 'order', 'cancel', '-s', 'BTCUSDT', '--order-id', notAnInteger]), notAnInteger).rejects.toThrow(/must be an integer|argument missing|required/);
    }
  });

  it('sub-account api-key create (v2 by default, publicKey in the body) and ip rules', async () => {
    const r = await dryRun(['subaccount', 'api-key', 'create', '-e', 's@x.io', '--name', 'bot', '--ip-status', '2', '--ip', '1.2.3.4, 5.6.7.8', '--can-trade', 'true']);
    expect(r.request.endpoint).toBe('POST /sapi/v2/sub-account/subAccountApi (publicKey in the body)');
    expect(r.request.params).toEqual({ email: 's@x.io', apiName: 'bot', status: 2, canTrade: 'true', ipAddress: '1.2.3.4,5.6.7.8' });
    await expect(dryRun(['subaccount', 'api-key', 'create', '-e', 's@x.io', '--name', 'bot', '--ip-status', '2'])).rejects.toThrow(/ipAddress/);
    const v1 = await dryRun(['subaccount', 'api-key', 'create', '-e', 's@x.io', '--name', 'bot', '--ip-status', '1', '--v1']);
    expect(v1.request.endpoint).toBe('POST /sapi/v1/sub-account/subAccountApi');
    const d = await dryRun(['subaccount', 'api-key', 'delete', '-e', 's@x.io', '-k', 'KEY']);
    expect(d.request).toEqual({ endpoint: 'DELETE /sapi/v1/sub-account/subAccountApi', params: { email: 's@x.io', subAccountApiKey: 'KEY' } });
    await expect(dryRun(['subaccount', 'api-key', 'permissions', '-e', 's@x.io', '-k', 'KEY'])).rejects.toThrow(/one of canTrade/);
  });

  it('move-position previews the indexed native fields', async () => {
    const r = await dryRun(['subaccount', 'move-position', '--from-email', 'a@x.io', '--to-email', 'b@x.io', '--positions', '[{"symbol":"btcusdt","quantity":"0.001"}]']);
    expect(r.request.params).toEqual({ fromUserEmail: 'a@x.io', toUserEmail: 'b@x.io', productType: 'UM', 'orderArgs[0].symbol': 'BTCUSDT', 'orderArgs[0].quantity': '0.001', 'orderArgs[0].positionSide': 'BOTH' });
    expect(() => checkMovePositions([{ symbol: 'X', quantity: '1', positionSide: 'UP' }])).toThrow(/positionSide/);
    expect(() => checkMovePositions(new Array(11).fill({ symbol: 'X', quantity: '1' }))).toThrow(/1–10/);
    expect(() => checkMovePositions([{ symbol: 'X', quantity: 'abc' }])).toThrow(/decimal/);
  });

  it('sub-account margin / options / managed', async () => {
    expect((await dryRun(['subaccount', 'margin-transfer', '-e', 's@x.io', '-a', 'usdt', '--amount', '3', '--type', '2'])).request).toEqual({ endpoint: 'POST /sapi/v1/sub-account/margin/transfer', params: { email: 's@x.io', asset: 'USDT', amount: '3', type: '2' } });
    expect((await dryRun(['subaccount', 'enable-options', '-e', 's@x.io'])).request.endpoint).toBe('POST /sapi/v1/sub-account/eoptions/enable');
    expect((await dryRun(['subaccount', 'managed', 'deposit', '--to-email', 'm@x.io', '-a', 'btc', '--amount', '0.1'])).request.params).toEqual({ toEmail: 'm@x.io', asset: 'BTC', amount: '0.1' });
    const w = await dryRun(['subaccount', 'managed', 'withdraw', '--from-email', 'm@x.io', '-a', 'btc', '--amount', '0.1', '--transfer-date', '2027-01-01T00:00:00Z']);
    expect(w.request.params).toEqual({ fromEmail: 'm@x.io', asset: 'BTC', amount: '0.1', transferDate: 1798761600000 });
  });

  it('wsapi call: write methods preview (nothing opened), unknown methods rejected, methods list offline', async () => {
    const r = await dryRun(['wsapi', 'call', 'futures', 'order.place', '--params', '{"symbol":"BTCUSDT","side":"BUY","type":"LIMIT","quantity":"0.01","price":"50000","timeInForce":"GTC"}']);
    expect(r.action).toBe('wsapi.futures.order.place');
    expect(r.request).toEqual({ url: 'wss://ws-fapi.binance.com/ws-fapi/v1', method: 'order.place', security: 'SIGNED', params: { symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', quantity: '0.01', price: '50000', timeInForce: 'GTC' } });
    await expect(dryRun(['wsapi', 'call', 'spot', 'order.nope'])).rejects.toThrow(/unknown spot WebSocket API method/);
    await expect(dryRun(['wsapi', 'call', 'coinm', 'algoOrder.cancel', '--params', '[1]'])).rejects.toThrow(/JSON object/);
    const rows = wsApiMethodRows('coinm');
    expect(rows.find((x) => x.method === 'userDataStream.start')).toEqual({ product: 'coinm', method: 'userDataStream.start', security: 'KEY', write: true });
    expect(wsApiMethodRows().length).toBe(55 + 21 + 15);
  });

  it('futures key scope: futures* credentials are used only when futuresApiKey is set', () => {
    const c = { apiKey: 'spot', secretKey: 's', futuresApiKey: 'fut', futuresPrivateKeyPath: '~/f.pem' };
    expect(scopedCredentials(c, 'spot')).toMatchObject({ apiKey: 'spot', secretKey: 's' });
    expect(scopedCredentials(c, 'futures')).toMatchObject({ apiKey: 'fut', secretKey: undefined, privateKeyPath: '~/f.pem' });
    expect(scopedCredentials({ apiKey: 'spot', secretKey: 's' }, 'futures')).toMatchObject({ apiKey: 'spot', secretKey: 's' });
  });

  it('opoco has no pending quote-notional flags (not documented for OPOCO); otoco keeps them', async () => {
    const base = ['spot', 'orderlist'];
    const w = ['--working-type', 'limit', '--working-side', 'buy', '--working-price', '1', '--working-qty', '1', '--pending-side', 'sell', '--pending-above-type', 'limit-maker', '-s', 'BTCUSDT'];
    await expect(dryRun([...base, 'opoco', ...w, '--pending-above-quote-notional-limit', '5'])).rejects.toThrow();
    const r = await dryRun([...base, 'otoco', ...w, '--pending-qty', '1', '--pending-above-quote-notional-limit', '5']);
    expect(r.request.params.pendingAboveQuoteNotionalLimit).toBe('5');
  });
});
