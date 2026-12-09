import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LighterClient } from '../client';
import { registerLighterCommands } from '../commands';
import { candleWindow } from '../commands/market';
import { pctToTicks } from '../commands/misc';
import { betweenSeconds, buildBatch, buildModifyParams, orderInputFromFlags } from '../commands/order';
import { expiryFrom, parseDuration } from '../commands/shared';
import { statsSubscriptions } from '../commands/stream';
import { generateLighterApiKey, LighterSigner } from '../signing';
import { buildOrderParams, type LighterMarketMeta } from '../orders';

const ETH: LighterMarketMeta = { marketId: 0, symbol: 'ETH', marketType: 'perp', status: 'active', sizeDecimals: 4, priceDecimals: 2, minBaseAmount: '0.0020', minQuoteAmount: '10', maxLeverage: 50 };

describe('flag parsing helpers', () => {
  it('durations and expiry', () => {
    expect(parseDuration('90s')).toBe(90_000);
    expect(parseDuration('15m')).toBe(900_000);
    expect(parseDuration('7d')).toBe(604_800_000);
    expect(parseDuration('30')).toBe(30_000);
    expect(() => parseDuration('1w')).toThrow();
    expect(expiryFrom({ expireIn: 3_600_000 }, 1000)).toBe(3_601_000);
    expect(expiryFrom({ expiry: 5 }, 1000)).toBe(5);
    expect(() => expiryFrom({ expiry: 5, expireIn: 5 })).toThrow(/not both/);
  });

  it('order flags → signed params', () => {
    const now = 1_796_000_000_000;
    const input = orderInputFromFlags({ side: 'sell', type: 'limit', qty: '0.5', price: '3200.5', tif: 'post-only', reduceOnly: true, clientId: '42', expireIn: 3_600_000 }, now);
    expect(input).toMatchObject({ side: 'sell', size: '0.5', price: '3200.5', tif: 'post-only', clientOrderIndex: '42', expiry: now + 3_600_000, rounding: 'strict' });
    expect(buildOrderParams(ETH, input, now)).toMatchObject({ isAsk: true, baseAmount: 5000n, price: 320050n, timeInForce: 2, reduceOnly: true, clientOrderIndex: '42', orderExpiry: now + 3_600_000 });
  });

  it('modify params, between_timestamps, percent ticks, candle window', () => {
    expect(buildModifyParams(ETH, { id: '281474976710700', qty: '0.1', price: '3000', triggerPrice: '2990' })).toEqual({ marketIndex: 0, index: '281474976710700', baseAmount: 1000n, price: 300000n, triggerPrice: 299000n });
    expect(() => buildModifyParams(ETH, { id: '1', qty: '0.12345', price: '3000' })).toThrow(/decimals/);
    expect(betweenSeconds(1_792_627_200_000, 1_792_713_600_999)).toBe('1792627200-1792713600');
    expect(betweenSeconds()).toBeUndefined();
    expect(pctToTicks('10', 1_000_000, 'fee')).toBe(100_000n);
    expect(pctToTicks('5.25', 10_000, 'share')).toBe(525n);
    expect(() => pctToTicks('5.255', 10_000, 'share')).toThrow(/2 decimals/);
    expect(() => pctToTicks('101', 10_000, 'share')).toThrow();
    expect(candleWindow({ resolution: '1h', count: 3 }, 10_800_000)).toEqual({ startTimestamp: 3_600_000, endTimestamp: 10_800_000, countBack: 3 });
  });

  it('market stats subscriptions: all, one, many (one subscription, ≤ 500 markets), partial', () => {
    expect(statsSubscriptions('market_stats', 'all')).toEqual([{ channel: 'market_stats/all', params: undefined }]);
    expect(statsSubscriptions('market_stats', [3, 3])).toEqual([{ channel: 'market_stats/3' }]);
    expect(statsSubscriptions('spot_market_stats', [2048, 2049])).toEqual([{ channel: 'spot_market_stats', params: { market_ids: [2048, 2049] } }]);
    const max = statsSubscriptions('market_stats', Array.from({ length: 500 }, (_, i) => i), true);
    expect(max).toHaveLength(1);
    expect((max[0].params as { market_ids: number[] }).market_ids).toHaveLength(500);
    expect(max[0].params).toMatchObject({ partial: true });
    // docs: "A request that would take the subscription above 500 markets is rejected and changes nothing"
    expect(() => statsSubscriptions('market_stats', Array.from({ length: 501 }, (_, i) => i), true)).toThrow(/at most 500/);
  });
});

describe('batch building', () => {
  it('turns entries into signer callbacks with consecutive nonces', async () => {
    const c = new LighterClient({ accountIndex: 1, apiKeyIndex: 4 });
    vi.spyOn(c, 'resolveMarket').mockResolvedValue(ETH);
    const ops = await buildBatch(
      c,
      [
        { op: 'create', symbol: 'ETH', side: 'buy', type: 'limit', qty: '0.05', price: '2900', clientId: '7' },
        { op: 'cancel', symbol: 'ETH', id: '5' },
        { op: 'modify', symbol: 'ETH', id: '7', qty: '0.06', price: '2901' },
      ],
      false,
      1_796_000_000_000,
    );
    expect(ops.map((o) => o.preview.op)).toEqual(['create', 'cancel', 'modify']);
    // STP / partner attributes go on create + modify only (a cancel with an integrator attribute is rejected)
    expect(ops.map((o) => o.orderLike)).toEqual([true, false, true]);
    const signer = new LighterSigner({ privateKey: generateLighterApiKey().privateKey, chainId: 304, accountIndex: 1, apiKeyIndex: 4 });
    const attrs = { integratorAccountIndex: 9, nonce: 1n, expiredAt: 1796000600000 };
    expect(ops[0].sign(signer, attrs).txInfo).toContain('"L2TxAttributes":{"1":9}');
    expect(ops[1].sign(signer, attrs).txInfo).toContain('"L2TxAttributes":null');
    await expect(buildBatch(c, [{ op: 'create', symbol: 'ETH', side: 'buy', type: 'market', qty: '1' }], false)).rejects.toThrow(/worst price/);
    await expect(buildBatch(c, [{ op: 'flip' as 'create', symbol: 'ETH' }], false)).rejects.toThrow(/op must be/);
  });
});

describe('CLI dry runs (no credentials, nothing sent)', () => {
  let home: string;
  let out: string[];
  const sent: string[] = [];

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'lighter-cli-'));
    vi.stubEnv('TOOLKIT_HOME', home);
    for (const k of ['LIGHTER_API_PRIVATE_KEY', 'LIGHTER_ACCOUNT_INDEX', 'LIGHTER_API_KEY_INDEX', 'LIGHTER_ETH_PRIVATE_KEY', 'LIGHTER_AUTH_TOKEN', 'LIGHTER_ENV']) vi.stubEnv(k, '');
    out = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const url = new URL(input);
      if ((init.method ?? 'GET') !== 'GET') sent.push(url.pathname);
      const body =
        url.pathname === '/api/v1/orderBooks'
          ? { code: 200, order_books: [{ symbol: 'ETH', market_id: 0, status: 'active' }] }
          : url.pathname === '/api/v1/orderBookDetails'
            ? { code: 200, order_book_details: [{ symbol: 'ETH', market_id: 0, market_type: 'perp', status: 'active', size_decimals: 4, price_decimals: 2, min_base_amount: '0.0020', min_quote_amount: '10', min_initial_margin_fraction: 200 }], spot_order_book_details: [] }
            : url.pathname === '/api/v1/orderBookOrders'
              ? { code: 200, asks: [{ price: '3000.00' }], bids: [{ price: '2999.50' }] }
              : { code: 404, message: 'unexpected' };
      return new Response(JSON.stringify(body), { status: 200 });
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a process that was just stopped may hold its folder a moment longer (Windows)
  });

  const run = async (...args: string[]) => {
    const program = new Command('2oolkit').exitOverride();
    registerLighterCommands(program.command('lighter'));
    await program.parseAsync(['node', '2oolkit', 'lighter', ...args]);
    return JSON.parse(out.join('\n'));
  };

  it('order create previews the signed integers without credentials', async () => {
    const preview = await run('order', 'create', '-s', 'ETH', '--side', 'buy', '-t', 'limit', '-q', '0.05', '-p', '2900', '--client-id', '9', '--json');
    expect(preview).toMatchObject({ dryRun: true, exchange: 'lighter', action: 'order.create' });
    expect(preview.request.order.signed).toMatchObject({ MarketIndex: '0', ClientOrderIndex: '9', BaseAmount: '500', Price: '290000', IsAsk: 0, Type: 0, TimeInForce: 1 });
    expect(sent).toEqual([]);
  });

  it('market order derives the worst price from the best ask', async () => {
    const preview = await run('order', 'create', '-s', 'ETH', '--side', 'buy', '-t', 'market', '-q', '0.05', '--slippage', '0.5', '--json');
    expect(preview.request.order.signed).toMatchObject({ Type: 1, TimeInForce: 0, Price: '301500', OrderExpiry: '0' });
    expect(preview.note).toMatch(/best ask 3000.00/);
  });

  it('tpsl previews an OTOCO group; leverage previews the margin fraction', async () => {
    const g = await run('order', 'tpsl', '-s', 'ETH', '--side', 'buy', '-q', '0.1', '-p', '2900', '--tp', '3300', '--sl', '2700', '--json');
    expect(g.request.grouping).toBe('OTOCO');
    expect(g.request.orders.map((o: { type: string }) => o.type)).toEqual(['limit', 'take-profit', 'stop-loss']);
    out.length = 0;
    const l = await run('position', 'leverage', 'ETH', '20', '--margin-mode', 'isolated', '--json');
    expect(l.request).toMatchObject({ marketIndex: 0, initialMarginFraction: 500, marginMode: 1 });
    expect(sent).toEqual([]);
  });

  it('apikey generate makes an ECDSA key, a Schnorr key on Robinhood Chain; register refuses an ECDSA key there', async () => {
    expect((await run('apikey', 'generate', '--json')).keyType).toBe('ecdsa');
    out.length = 0;
    expect((await run('apikey', 'generate', '--type', 'schnorr', '--json')).keyType).toBe('schnorr');
    out.length = 0;
    vi.stubEnv('TOOLKIT_PROFILE', 'lighter:not-made-yet'); // generate reads no setting: an account still to be made is fine
    expect((await run('apikey', 'generate', '--json')).keyType).toBe('ecdsa');
    vi.stubEnv('TOOLKIT_PROFILE', '');
    out.length = 0;
    vi.stubEnv('LIGHTER_ENV', 'rh');
    expect((await run('apikey', 'generate', '--json')).keyType).toBe('schnorr');
    out.length = 0;
    vi.stubEnv('LIGHTER_ETH_PRIVATE_KEY', '0x' + '4c'.repeat(32)); // made-up wallet key, as in client.test.ts
    vi.stubEnv('LIGHTER_ACCOUNT_INDEX', '99');
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void errors.push(a.join(' ')));
    const program = new Command('2oolkit').exitOverride();
    registerLighterCommands(program.command('lighter'));
    try {
      await program.parseAsync(['node', '2oolkit', 'lighter', 'apikey', 'register', '--index', '5', '--private-key', generateLighterApiKey('ecdsa').privateKey]);
      expect(errors.join('\n')).toMatch(/Robinhood Chain takes Schnorr API keys only/);
      expect(out).toEqual([]);
      expect(sent).toEqual([]);
    } finally {
      process.exitCode = 0;
    }
  });

  it('schedule-cancel and raw POST are dry runs too', async () => {
    const s = await run('order', 'schedule-cancel', '--in', '10m', '--json');
    expect(s.request.timeInForce).toBe('scheduled');
    out.length = 0;
    const r = await run('raw', 'POST', '/api/v1/changeAccountTier', '--params', '{"new_tier":"plus"}', '--json');
    expect(r).toMatchObject({ dryRun: true, action: 'raw', request: { method: 'POST', path: '/api/v1/changeAccountTier' } });
    expect(sent).toEqual([]);
  });
});
