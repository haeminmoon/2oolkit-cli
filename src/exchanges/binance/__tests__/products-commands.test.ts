import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Command } from 'commander';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerBinanceCommands } from '../commands';
import { checkTwap } from '../commands/algo';
import { checkMarginOco, checkMarginOrder, checkMarginOto, checkMarginOtoco } from '../commands/margin';
import { checkOptionsOrder } from '../commands/options';
import { checkPmAlgoOrder, checkPmConditionalOrder, checkPmOrder } from '../commands/pm';
import { digits, exactlyOne, isolatedParam, jsonArray, PRODUCT_DEFS } from '../commands/product-shared';
import { nativeName, type P, type WriteDef } from '../commands/shared';
import { DOC_INVENTORY } from './products-inventory';

// Never read the real ~/.2oolkit during tests; throwaway credentials only.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'binance-products-'));
const saved = { home: process.env.TOOLKIT_HOME, key: process.env.BINANCE_API_KEY, secret: process.env.BINANCE_SECRET_KEY, env: process.env.BINANCE_ENV };
beforeAll(() => {
  process.env.TOOLKIT_HOME = home;
  process.env.BINANCE_API_KEY = 'test-key';
  process.env.BINANCE_SECRET_KEY = 'test-secret';
  delete process.env.BINANCE_ENV;
});
afterAll(() => {
  for (const [k, v] of Object.entries({ TOOLKIT_HOME: saved.home, BINANCE_API_KEY: saved.key, BINANCE_SECRET_KEY: saved.secret, BINANCE_ENV: saved.env })) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a process that was just stopped may hold its folder a moment longer (Windows)
});

let out: string[] = [];
let err: string[] = [];
let fetched: string[] = [];
beforeEach(() => {
  out = [];
  err = [];
  fetched = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void err.push(a.join(' ')));
  vi.stubGlobal('fetch', async (url: string) => {
    fetched.push(url);
    return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
  });
  process.exitCode = undefined;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function program(): Command {
  const p = new Command('2oolkit').exitOverride();
  registerBinanceCommands(p.command('binance'));
  return p;
}

type Preview = { dryRun: boolean; action: string; note?: string; request: { endpoint: string; params: Record<string, unknown> } };

async function run(args: string[]): Promise<{ code: number | undefined; json: unknown }> {
  out = [];
  err = [];
  await program().parseAsync(['node', '2oolkit', 'binance', ...args, '--json']);
  const code = process.exitCode as number | undefined;
  process.exitCode = undefined;
  const text = (code ? err : out).join('\n');
  return { code, json: text ? JSON.parse(text) : undefined };
}

async function dryRun(args: string[]): Promise<Preview> {
  const r = await run(args);
  if (r.code) throw new Error(JSON.stringify(r.json));
  expect(fetched, 'a dry run must not touch the network').toEqual([]);
  return r.json as Preview;
}

async function fails(args: string[]): Promise<string> {
  const r = await run(args);
  expect(r.code).toBe(1);
  expect(fetched).toEqual([]);
  return (r.json as { message: string }).message;
}

// ─── Every CLI command ↔ documented endpoint and parameters ──────────────────────────────

const DOC = new Map<string, { auth: string; params: Map<string, boolean> }>();
for (const list of Object.values(DOC_INVENTORY)) {
  for (const line of list) {
    const [head, ps = ''] = line.split(' | ');
    const [method, p, auth] = head.split(' ');
    DOC.set(`${method} ${p}`, { auth, params: new Map(ps.split(' ').filter(Boolean).map((x) => [x.replace(/\*$/, ''), x.endsWith('*')])) });
  }
}

/** Documented-mandatory params the CLI fills itself (default value or derived from a flag). */
const FILLED = new Set([
  'GET /sapi/v1/margin/next-hourly-interest-rate isIsolated', // --isolated flag, "FALSE" when absent
  'POST /sapi/v1/margin/borrow-repay isIsolated',
  'POST /papi/v1/um/algo/order algoType', // only value CONDITIONAL is the default
  'POST /papi/v1/cm/algo/order algoType',
  'POST /eapi/v1/order type', // LIMIT is the only type and the default
]);

describe('binance product CLI: every command maps to one documented endpoint with its documented params', () => {
  beforeAll(() => {
    PRODUCT_DEFS.clear();
    program();
  });

  it('275 commands, one per documented operation', () => {
    const endpoints = [...PRODUCT_DEFS.values()].map((e) => /\((GET|POST|PUT|DELETE) (\/\S+)\)$/.exec(e.def.desc)?.slice(1, 3).join(' '));
    expect(endpoints.filter((e) => !e)).toEqual([]);
    expect(endpoints.length).toBe(275);
    expect(new Set(endpoints)).toEqual(new Set(DOC.keys()));
  });

  it('flags cover exactly the documented params; mandatory ones are required; GET = read, others = write + preview endpoint', () => {
    const problems: string[] = [];
    for (const [key, e] of PRODUCT_DEFS) {
      const ep = /\((GET|POST|PUT|DELETE) (\/\S+)\)$/.exec(e.def.desc)!.slice(1, 3).join(' ');
      const doc = DOC.get(ep)!;
      const specs = (e.def.opts ?? []) as P[];
      const names = specs.map(nativeName);
      const documented = [...doc.params.keys()];
      for (const n of documented) if (!names.includes(n)) problems.push(`${key}: missing flag for ${n}`);
      for (const n of names) if (!doc.params.has(n)) problems.push(`${key}: undocumented flag ${n}`);
      for (const s of specs) {
        const n = nativeName(s);
        const mandatory = doc.params.get(n);
        if (mandatory && !s.req && s.def === undefined && !FILLED.has(`${ep} ${n}`)) problems.push(`${key}: ${n} is mandatory but not required`);
        if (!mandatory && s.req) problems.push(`${key}: ${n} is optional in the docs but required`);
      }
      const isGet = ep.startsWith('GET ');
      if (isGet !== (e.kind === 'read')) problems.push(`${key}: ${ep} registered as ${e.kind}`);
      if (e.kind === 'write' && (e.def as WriteDef).endpoint !== ep) problems.push(`${key}: preview endpoint ${(e.def as WriteDef).endpoint} ≠ ${ep}`);
    }
    expect(problems).toEqual([]);
  });
});

// ─── Flag → payload mapping (dry runs) ───────────────────────────────────────

describe('binance product CLI → native payload (dry run, nothing sent)', () => {
  it('margin order create: enums, --isolated → "TRUE", side effect note', async () => {
    const r = await dryRun(['margin', 'order', 'create', '-s', 'btcusdt', '--side', 'buy', '-t', 'stop-loss-limit', '-q', '0.01', '-p', '49000', '--trigger-price', '50000', '--tif', 'gtc', '--isolated', '--side-effect-type', 'auto-borrow-repay', '--auto-repay-at-cancel', 'false', '--client-id', 'c1', '--stp', 'expire-maker']);
    expect(r.action).toBe('margin.order.create');
    expect(r.request).toEqual({
      endpoint: 'POST /sapi/v1/margin/order',
      params: { symbol: 'BTCUSDT', side: 'BUY', type: 'STOP_LOSS_LIMIT', isIsolated: 'TRUE', quantity: '0.01', price: '49000', stopPrice: '50000', newClientOrderId: 'c1', sideEffectType: 'AUTO_BORROW_REPAY', timeInForce: 'GTC', selfTradePreventionMode: 'EXPIRE_MAKER', autoRepayAtCancel: 'false' },
    });
    expect(r.note).toMatch(/1500/);
  });

  it('margin cancel: --client-id → origClientOrderId, --new-client-id → newClientOrderId', async () => {
    const r = await dryRun(['margin', 'order', 'cancel', '-s', 'BTCUSDT', '--client-id', 'old', '--new-client-id', 'new']);
    expect(r.request).toEqual({ endpoint: 'DELETE /sapi/v1/margin/order', params: { symbol: 'BTCUSDT', origClientOrderId: 'old', newClientOrderId: 'new' } });
  });

  it('margin OTOCO legs map to working*/pendingAbove*/pendingBelow*', async () => {
    const r = await dryRun([
      'margin', 'orderlist', 'otoco', '-s', 'BTCUSDT', '--working-type', 'limit', '--working-side', 'buy', '--working-price', '50000', '--working-qty', '1', '--working-tif', 'gtc',
      '--pending-side', 'sell', '--pending-qty', '1', '--pending-above-type', 'limit-maker', '--pending-above-price', '55000', '--pending-below-type', 'stop-loss', '--pending-below-trigger-price', '48000',
    ]);
    expect(r.request.params).toEqual({
      symbol: 'BTCUSDT', workingType: 'LIMIT', workingSide: 'BUY', workingPrice: '50000', workingQuantity: '1', pendingSide: 'SELL', pendingQuantity: '1', pendingAboveType: 'LIMIT_MAKER',
      workingTimeInForce: 'GTC', pendingAbovePrice: '55000', pendingBelowType: 'STOP_LOSS', pendingBelowStopPrice: '48000',
    });
  });

  it('margin borrow-repay: cross sends isIsolated=FALSE; isolated needs the symbol', async () => {
    const r = await dryRun(['margin', 'loan', 'borrow-repay', '-a', 'usdt', '--amount', '10', '-t', 'repay']);
    expect(r.request.params).toEqual({ asset: 'USDT', amount: '10', type: 'REPAY', isIsolated: 'FALSE' });
    expect(r.note).toBe('repays 10 USDT (cross)');
    expect(await fails(['margin', 'loan', 'borrow-repay', '-a', 'USDT', '--amount', '10', '-t', 'borrow', '--isolated'])).toMatch(/symbol/);
    const iso = await dryRun(['margin', 'loan', 'borrow-repay', '-a', 'USDT', '--amount', '10', '-t', 'borrow', '--isolated', '-s', 'btcusdt']);
    expect(iso.request.params).toMatchObject({ isIsolated: 'TRUE', symbol: 'BTCUSDT' });
  });

  it('margin listen token takes a boolean isIsolated; special key delete needs a key or a name', async () => {
    const r = await dryRun(['margin', 'listen-key', 'token', '--isolated', '-s', 'BNBUSDT', '--validity', '3600000']);
    expect(r.request).toEqual({ endpoint: 'POST /sapi/v1/userListenToken', params: { symbol: 'BNBUSDT', isIsolated: 'true', validity: 3600000 } });
    expect(await fails(['margin', 'special-key', 'delete'])).toMatch(/apiKey \/ apiName/);
    const d = await dryRun(['margin', 'special-key', 'delete', '--special-key', 'abc']);
    expect(d.request.params).toEqual({ apiKey: 'abc' });
  });

  it('options order create: LIMIT default, ids kept as strings, MMP / post-only flags', async () => {
    const r = await dryRun(['options', 'order', 'create', '-s', 'btc-261225-85000-c', '--side', 'sell', '-q', '0.1', '-p', '25', '--post-only', '--is-mmp', '--client-id', 'x']);
    expect(r.request).toEqual({ endpoint: 'POST /eapi/v1/order', params: { symbol: 'BTC-261225-85000-C', side: 'SELL', type: 'LIMIT', quantity: '0.1', price: '25', postOnly: 'true', clientOrderId: 'x', isMmp: 'true' } });
    const c = await dryRun(['options', 'order', 'cancel', '-s', 'BTC-261225-85000-C', '--order-id', '4611875134427365377']);
    expect(c.request.params.orderId).toBe('4611875134427365377');
    expect(await fails(['options', 'order', 'cancel', '-s', 'BTC-261225-85000-C', '--order-id', '12.5'])).toMatch(/whole number/);
    expect(await fails(['options', 'order', 'create', '-s', 'X', '--side', 'buy', '-q', '1'])).toMatch(/price/);
  });

  it('options batch orders / legs as JSON; batch cancel id lists', async () => {
    const r = await dryRun(['options', 'order', 'batch-create', '--orders', '[{"symbol":"BTC-261225-85000-C","side":"BUY","type":"LIMIT","quantity":"0.1","price":"5"}]']);
    expect(r.request.params.orders).toEqual([{ symbol: 'BTC-261225-85000-C', side: 'BUY', type: 'LIMIT', quantity: '0.1', price: '5' }]);
    expect(await fails(['options', 'order', 'batch-create', '--orders', JSON.stringify(Array(11).fill({ quantity: '1', price: '1' }))])).toMatch(/at most 10/);
    expect(await fails(['options', 'block', 'create', '--liquidity', 'taker', '--legs', '[{"a":1},{"b":2}]'])).toMatch(/at most 1/);
    const c = await dryRun(['options', 'order', 'batch-cancel', '-s', 'BTC-261225-85000-C', '--order-ids', '4611875134427365377,4611875134427365378']);
    expect(c.request.params.orderIds).toEqual(['4611875134427365377', '4611875134427365378']);
    expect(await fails(['options', 'order', 'batch-cancel', '-s', 'BTC-261225-85000-C'])).toMatch(/orderIds \/ clientOrderIds/);
  });

  it('options MMP / countdown', async () => {
    const r = await dryRun(['options', 'mm', 'mmp-set', '--underlying', 'btcusdt', '--window-time-in-milliseconds', '3000', '--frozen-time-in-milliseconds', '300000', '--qty-limit', '10', '--delta-limit', '5']);
    expect(r.request).toEqual({ endpoint: 'POST /eapi/v1/mmpSet', params: { underlying: 'BTCUSDT', windowTimeInMilliseconds: 3000, frozenTimeInMilliseconds: 300000, qtyLimit: '10', deltaLimit: '5' } });
    expect(await fails(['options', 'mm', 'countdown-set', '--underlying', 'BTCUSDT', '--countdown-time', '1000'])).toMatch(/5000/);
    const off = await dryRun(['options', 'mm', 'countdown-set', '--underlying', 'BTCUSDT', '--countdown-time', '0']);
    expect(off.request.params.countdownTime).toBe(0);
  });

  it('pm um create / algo-create / modify / cm conditional', async () => {
    const r = await dryRun(['pm', 'um', 'create', '-s', 'btcusdt', '--side', 'buy', '-t', 'limit', '-q', '0.01', '--tif', 'gtd', '-p', '50000', '--good-till-date', '4102444800000', '--position-side', 'long']);
    expect(r.request).toEqual({ endpoint: 'POST /papi/v1/um/order', params: { symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', positionSide: 'LONG', timeInForce: 'GTD', quantity: '0.01', price: '50000', goodTillDate: 4102444800000 } });
    const a = await dryRun(['pm', 'cm', 'algo-create', '-s', 'BTCUSD_PERP', '--side', 'sell', '-t', 'trailing-stop-market', '-q', '1', '--callback-rate', '1', '--activate-price', '60000', '--reduce-only']);
    expect(a.request).toEqual({ endpoint: 'POST /papi/v1/cm/algo/order', params: { algoType: 'CONDITIONAL', symbol: 'BTCUSD_PERP', side: 'SELL', type: 'TRAILING_STOP_MARKET', quantity: '1', reduceOnly: 'true', activatePrice: '60000', callbackRate: '1' } });
    const m = await dryRun(['pm', 'um', 'modify', '-s', 'BTCUSDT', '--side', 'buy', '-q', '1', '-p', '1', '--order-id', '7']);
    expect(m.request).toEqual({ endpoint: 'PUT /papi/v1/um/order', params: { symbol: 'BTCUSDT', side: 'BUY', quantity: '1', price: '1', orderId: 7 } });
    const c = await dryRun(['pm', 'cm', 'conditional-create', '-s', 'BTCUSD_PERP', '--side', 'sell', '--strategy-type', 'stop-market', '--trigger-price', '60000']);
    expect(c.request.params).toEqual({ symbol: 'BTCUSD_PERP', side: 'SELL', strategyType: 'STOP_MARKET', stopPrice: '60000' });
    expect(await fails(['pm', 'um', 'cancel', '-s', 'BTCUSDT'])).toMatch(/orderId \/ origClientOrderId/);
  });

  it('pm margin borrow / pm pro / pm leverage', async () => {
    const b = await dryRun(['pm', 'margin', 'borrow', '-a', 'usdt', '--amount', '100']);
    expect(b.request).toEqual({ endpoint: 'POST /papi/v1/marginLoan', params: { asset: 'USDT', amount: '100' } });
    expect(b.note).toBe('borrows 100 USDT');
    const p = await dryRun(['pm', 'pro', 'delta-mode-set', '--delta-enabled', 'true']);
    expect(p.request).toEqual({ endpoint: 'POST /sapi/v1/portfolio/delta-mode', params: { deltaEnabled: 'true' } });
    const l = await dryRun(['pm', 'um', 'leverage', '-s', 'BTCUSDT', '--leverage', '20']);
    expect(l.request).toEqual({ endpoint: 'POST /papi/v1/um/leverage', params: { symbol: 'BTCUSDT', leverage: 20 } });
  });

  it('algo twap / vp', async () => {
    const r = await dryRun(['algo', 'futures', 'twap', '-s', 'BTCUSDT', '--side', 'sell', '-q', '1', '--duration', '600', '--position-side', 'short', '--limit-price', '60000', '--client-id', 'a'.repeat(32)]);
    expect(r.request).toEqual({ endpoint: 'POST /sapi/v1/algo/futures/newOrderTwap', params: { symbol: 'BTCUSDT', side: 'SELL', quantity: '1', duration: 600, positionSide: 'SHORT', clientAlgoId: 'a'.repeat(32), limitPrice: '60000' } });
    expect(await fails(['algo', 'spot', 'twap', '-s', 'BTCUSDT', '--side', 'buy', '-q', '1', '--duration', '60'])).toMatch(/300–86400/);
    const v = await dryRun(['algo', 'spot', 'vp', '-s', 'BTCUSDT', '--side', 'buy', '-q', '1', '--urgency', 'high']);
    expect(v.request).toEqual({ endpoint: 'POST /sapi/v1/algo/spot/newOrderVp', params: { symbol: 'BTCUSDT', side: 'BUY', quantity: '1', urgency: 'HIGH' } });
    expect(await fails(['algo', 'futures', 'cancel'])).toMatch(/algoId \/ clientAlgoId/);
  });

  it('convert quote / limit-place / accept', async () => {
    const q = await dryRun(['convert', 'quote', '--from-asset', 'usdt', '--to-asset', 'btc', '--to-amount', '0.001', '--wallet-type', 'spot-funding', '--valid-time', '30s']);
    expect(q.request).toEqual({ endpoint: 'POST /sapi/v1/convert/getQuote', params: { fromAsset: 'USDT', toAsset: 'BTC', toAmount: '0.001', walletType: 'SPOT_FUNDING', validTime: '30s' } });
    expect(await fails(['convert', 'quote', '--from-asset', 'USDT', '--to-asset', 'BTC', '--from-amount', '1', '--to-amount', '1'])).toMatch(/exactly one/);
    const l = await dryRun(['convert', 'limit-place', '--base-asset', 'btc', '--quote-asset', 'usdt', '--limit-price', '50000', '--side', 'buy', '--expired-type', '7-d', '--quote-amount', '100']);
    expect(l.request.params).toEqual({ baseAsset: 'BTC', quoteAsset: 'USDT', limitPrice: '50000', side: 'BUY', expiredType: '7_D', quoteAmount: '100' });
    const a = await dryRun(['convert', 'accept', '--quote-id', 'q1']);
    expect(a.request).toEqual({ endpoint: 'POST /sapi/v1/convert/acceptQuote', params: { quoteId: 'q1' } });
  });

  it('options / pm raw: GET runs without --yes, others preview; path prefix enforced', async () => {
    const g = await run(['options', 'raw', 'GET', '/eapi/v1/ticker', '--params', '{"symbol":"BTC-261225-85000-C"}']);
    expect(g.code).toBeUndefined();
    expect(fetched).toEqual(['https://eapi.binance.com/eapi/v1/ticker?symbol=BTC-261225-85000-C']);
    fetched = [];
    const w = (await run(['pm', 'raw', 'DELETE', '/papi/v1/um/allOpenOrders', '--params', '{"symbol":"BTCUSDT"}', '--private'])).json as Preview & { request: Record<string, unknown> };
    expect(w).toMatchObject({ dryRun: true, action: 'raw', request: { method: 'DELETE', path: '/papi/v1/um/allOpenOrders', security: 'SIGNED' } });
    expect(fetched).toEqual([]);
    expect(await fails(['options', 'raw', 'GET', '/fapi/v1/time'])).toMatch(/\/eapi\//);
  });
});

// ─── Validation helpers ──────────────────────────────────────────────────────

describe('binance product validation', () => {
  it('checkMarginOrder: per-type mandatory params', () => {
    expect(() => checkMarginOrder({ type: 'MARKET' })).toThrow(/--qty or --quote-order-qty/);
    expect(() => checkMarginOrder({ type: 'MARKET', quoteOrderQty: '10' })).not.toThrow();
    expect(() => checkMarginOrder({ type: 'LIMIT', quantity: '1', price: '1' })).toThrow(/timeInForce/);
    expect(() => checkMarginOrder({ type: 'STOP_LOSS', quantity: '1' })).toThrow(/stopPrice \/ trailingDelta/);
    expect(() => checkMarginOrder({ type: 'TAKE_PROFIT_LIMIT', quantity: '1', price: '1', timeInForce: 'GTC', trailingDelta: 100 })).not.toThrow();
    expect(() => checkMarginOrder({ type: 'LIMIT_MAKER', quantity: '1' })).toThrow(/price/);
    expect(() => checkMarginOco({ stopLimitPrice: '1' })).toThrow(/stopLimitTimeInForce/);
  });

  it('OTO / OTOCO leg rules (incl. trailing delta ⇒ price, 2026-06-15)', () => {
    expect(() => checkMarginOto({ workingType: 'LIMIT' })).toThrow(/workingTimeInForce/);
    expect(() => checkMarginOto({ workingType: 'LIMIT_MAKER', pendingType: 'LIMIT', pendingPrice: '1' })).toThrow(/pendingTimeInForce/);
    expect(() => checkMarginOto({ workingType: 'LIMIT_MAKER', pendingType: 'STOP_LOSS', pendingTrailingDelta: '100' })).toThrow(/pendingPrice/);
    expect(() => checkMarginOtoco({ workingType: 'LIMIT_MAKER', pendingAboveType: 'LIMIT_MAKER', pendingAbovePrice: '1', pendingBelowType: 'STOP_LOSS_LIMIT', pendingBelowPrice: '1', pendingBelowStopPrice: '1' })).toThrow(/pendingBelowTimeInForce/);
    expect(() => checkMarginOtoco({ workingType: 'LIMIT_MAKER', pendingAboveType: 'LIMIT_MAKER', pendingAbovePrice: '1' })).not.toThrow();
  });

  it('options / pm / algo checks', () => {
    expect(() => checkOptionsOrder({ type: 'MARKET', quantity: '1', price: '1' })).toThrow(/LIMIT only/);
    expect(() => checkPmOrder({ type: 'LIMIT', quantity: '1', timeInForce: 'GTC', priceMatch: 'QUEUE' })).not.toThrow();
    expect(() => checkPmOrder({ type: 'LIMIT', quantity: '1', timeInForce: 'GTD', price: '1' })).toThrow(/goodTillDate/);
    expect(() => checkPmOrder({ type: 'MARKET' })).toThrow(/quantity/);
    expect(() => checkPmAlgoOrder({ type: 'STOP_MARKET', triggerPrice: '1', closePosition: 'true', quantity: '1' })).toThrow(/cannot be combined/);
    expect(() => checkPmAlgoOrder({ type: 'STOP', triggerPrice: '1', price: '1', closePosition: 'true' })).toThrow(/STOP_MARKET \/ TAKE_PROFIT_MARKET only/);
    expect(() => checkPmAlgoOrder({ type: 'STOP', triggerPrice: '1', quantity: '1' })).toThrow(/price/);
    expect(() => checkPmAlgoOrder({ type: 'TRAILING_STOP_MARKET', quantity: '1' })).toThrow(/callbackRate/);
    expect(() => checkPmConditionalOrder({ strategyType: 'TAKE_PROFIT', quantity: '1', price: '1' })).toThrow(/stopPrice/);
    expect(() => checkTwap({ duration: 86401 })).toThrow();
    expect(() => checkTwap({ duration: 300 })).not.toThrow();
  });

  it('shared helpers', () => {
    const p: Record<string, unknown> = { isIsolated: 'true' };
    isolatedParam(p);
    expect(p.isIsolated).toBe('TRUE');
    const q: Record<string, unknown> = {};
    isolatedParam(q, true);
    expect(q.isIsolated).toBe('FALSE');
    expect(() => digits({ a: '123', b: '9'.repeat(25) }, 'a', 'b')).not.toThrow();
    expect(() => digits({ a: '-1' }, 'a')).toThrow();
    expect(() => exactlyOne({ a: 1, b: 2 }, 'a', 'b')).toThrow();
    expect(() => exactlyOne({}, 'a', 'b')).toThrow();
    expect(() => jsonArray({ x: [] }, 'x', '--x', 2)).toThrow(/non-empty/);
    expect(() => jsonArray({ x: [1] }, 'x', '--x', 2)).toThrow(/objects/);
  });
});
