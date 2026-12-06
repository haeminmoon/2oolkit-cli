import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BinanceAlgoClient } from '../algo';
import { BinanceApiError } from '../base';
import { BinanceClient } from '../client';
import { BinanceConvertClient } from '../convert';
import { parseJsonLossless, quoteUnsafeIntegers } from '../lossless-json';
import { BinanceMarginClient, buildMarginListenTokenSubscribe, marginRiskStreamUrl, marginUserStreamUrl } from '../margin';
import { BinanceOptionsClient, idList, OPTIONS_HOSTS, optionsStreamRoute, optionsStreamTargets, optionsUserStreamUrl } from '../options';
import { BinancePortfolioMarginClient, BinancePortfolioMarginProClient, pmProUserStreamUrl, pmUserStreamUrl } from '../portfolio-margin';
import { BinanceSigner } from '../signing';
import { DOC_INVENTORY } from './products-inventory';

/**
 * Margin / options / portfolio margin (+ pro) / algo / convert clients against the official endpoint inventory.
 */

const SECRET = 'NhqPtmdSJYdKjVHjA7PZj4Mge3R5YNiP1e3UZjInClVN65XAbvqqM6A7H5fATj0j';
const NOW = 1700000000000;
const creds = { apiKey: 'k', secretKey: SECRET };
const opts = { now: () => NOW };

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}
let calls: Call[] = [];
let reply: { status?: number; text?: string } = {};

beforeEach(() => {
  calls = [];
  reply = {};
  vi.stubGlobal('fetch', async (url: string, init: { method: string; headers: Record<string, string>; body?: unknown }) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    return new Response(reply.text ?? '{}', { status: reply.status ?? 200, headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => vi.unstubAllGlobals());

const last = () => calls[calls.length - 1];
const query = (c: Call) => c.url.slice(c.url.indexOf('?') + 1);
const sig = (payload: string) => new BinanceSigner({ secretKey: SECRET }).sign(payload);

// ─── Inventory: every documented endpoint is implemented, with the documented auth ────────────────────

interface Annotated {
  fn: string;
  method: string;
  path: string;
  auth: 'SIGNED' | 'KEY' | 'NONE';
}

/** `/** METHOD /path — … *\/` + method name, restricted to one class body. */
function annotations(file: string, cls: string): Annotated[] {
  const full = fs.readFileSync(path.join(__dirname, '..', file), 'utf-8');
  const start = full.indexOf(`export class ${cls} `);
  const next = full.indexOf('\nexport class ', start + 10);
  const src = full.slice(start, next === -1 ? undefined : next);
  const out: Annotated[] = [];
  const re = /\/\*\* (GET|POST|PUT|DELETE) (\/\S+)[^\n]*?\*\/\n\s+(\w+)\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const body = src.slice(m.index, src.indexOf('\n  }', m.index));
    const auth = /this\.signed[<(]/.test(body) ? 'SIGNED' : /this\.keyed[<(]/.test(body) ? 'KEY' : 'NONE';
    out.push({ fn: m[3], method: m[1], path: m[2], auth });
  }
  return out;
}

const PRODUCTS: Array<{ key: keyof typeof DOC_INVENTORY; file: string; cls: string; host: string; make: () => object }> = [
  { key: 'margin', file: 'margin.ts', cls: 'BinanceMarginClient', host: 'https://api.binance.com', make: () => new BinanceMarginClient(creds, opts) },
  { key: 'options', file: 'options.ts', cls: 'BinanceOptionsClient', host: 'https://eapi.binance.com', make: () => new BinanceOptionsClient(creds, opts) },
  { key: 'pm', file: 'portfolio-margin.ts', cls: 'BinancePortfolioMarginClient', host: 'https://papi.binance.com', make: () => new BinancePortfolioMarginClient(creds, opts) },
  { key: 'pmPro', file: 'portfolio-margin.ts', cls: 'BinancePortfolioMarginProClient', host: 'https://api.binance.com', make: () => new BinancePortfolioMarginProClient(creds, opts) },
  { key: 'algo', file: 'algo.ts', cls: 'BinanceAlgoClient', host: 'https://api.binance.com', make: () => new BinanceAlgoClient(creds, opts) },
  { key: 'convert', file: 'convert.ts', cls: 'BinanceConvertClient', host: 'https://api.binance.com', make: () => new BinanceConvertClient(creds, opts) },
];

describe('binance products: implemented surface = documented surface', () => {
  for (const p of PRODUCTS) {
    const list = annotations(p.file, p.cls);
    const doc = DOC_INVENTORY[p.key].map((e) => e.split(' | ')[0]);

    it(`${p.key}: ${doc.length} documented operations, each implemented once with the documented auth`, () => {
      const impl = list.map((a) => `${a.method} ${a.path} ${a.auth}`).sort();
      expect(impl).toEqual([...doc].sort());
      expect(new Set(list.map((a) => a.fn)).size).toBe(list.length);
    });

    it(`${p.key}: every method sends its annotated method, host, path and auth`, async () => {
      const client = p.make() as Record<string, (x?: unknown) => Promise<unknown>>;
      for (const a of list) {
        calls = [];
        await client[a.fn]({ symbol: 'BTCUSDT' });
        expect(calls, a.fn).toHaveLength(1);
        const url = new URL(calls[0].url);
        expect(`${calls[0].method} ${url.origin}${url.pathname}`, a.fn).toBe(`${a.method} ${p.host}${a.path}`);
        const signed = url.searchParams.has('signature') && url.searchParams.has('timestamp');
        expect({ fn: a.fn, signed, key: calls[0].headers['X-MBX-APIKEY'] === 'k' }).toEqual({ fn: a.fn, signed: a.auth === 'SIGNED', key: a.auth !== 'NONE' });
      }
    });
  }

  it('totals: 275 operations across the six clients', () => {
    expect(Object.values(DOC_INVENTORY).reduce((n, l) => n + l.length, 0)).toBe(275);
  });
});

// ─── Transport details ──────────────────────────────────────────────────────

describe('binance products: request bytes', () => {
  it('margin order: params in insertion order + timestamp, signature over exactly the sent query', async () => {
    await new BinanceMarginClient(creds, opts).newOrder({ symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', isIsolated: 'TRUE', quantity: '0.01', price: '50000', timeInForce: 'GTC', sideEffectType: 'MARGIN_BUY' });
    const payload = `symbol=BTCUSDT&side=BUY&type=LIMIT&isIsolated=TRUE&quantity=0.01&price=50000&timeInForce=GTC&sideEffectType=MARGIN_BUY&timestamp=${NOW}`;
    expect(last().url).toBe(`https://api.binance.com/sapi/v1/margin/order?${payload}&signature=${sig(payload)}`);
    expect(last().method).toBe('POST');
    expect(last().body).toBeUndefined();
  });

  it('options batch orders: orders array sent as compact JSON, percent-encoded, and signed', async () => {
    const orders = [{ symbol: 'BTC-261225-85000-C', side: 'BUY' as const, type: 'LIMIT' as const, quantity: '0.1', price: '5', timeInForce: 'GTC' as const }];
    await new BinanceOptionsClient(creds, opts).newBatchOrders({ orders });
    const payload = `orders=${encodeURIComponent(JSON.stringify(orders))}&timestamp=${NOW}`;
    expect(query(last())).toBe(`${payload}&signature=${sig(payload)}`);
  });

  it('options batch cancel keeps 19-digit order ids exact', async () => {
    await new BinanceOptionsClient(creds, opts).cancelBatchOrders({ symbol: 'BTC-261225-85000-C', orderIds: ['4611875134427365377', 4611875134427365n] });
    const q = new URLSearchParams(query(last()));
    expect(q.get('orderIds')).toBe('[4611875134427365377,4611875134427365]');
    expect(() => idList(['12a'])).toThrow(/digits/);
  });

  it('every product keeps an integer above 2^53 exact in a response, and leaves the others as numbers', async () => {
    // the id is the one of the options API docs; the margin client stands for every client that is not the options one
    reply.text = '[{"orderId":4611875134427365377,"symbol":"BTCUSDT","price":"5","origQty":"0.1","time":1592465880683,"updateTime":9007199254740991}]';
    const rows = (await new BinanceMarginClient(creds, opts).openOrders({ symbol: 'BTCUSDT' })) as Array<Record<string, unknown>>;
    expect(rows[0].orderId).toBe('4611875134427365377');
    expect(rows[0].time).toBe(1592465880683);
    expect(rows[0].updateTime).toBe(Number.MAX_SAFE_INTEGER); // the largest a number holds exactly is still a number
    expect(rows[0].price).toBe('5');
    reply = { status: 400, text: '{"code":-2013,"msg":"Order does not exist."}' };
    await expect(new BinanceMarginClient(creds, opts).openOrders({ symbol: 'X' })).rejects.toMatchObject({ code: -2013, status: 400 });
    reply = { status: 502, text: '<html>Bad Gateway</html>' };
    await expect(new BinanceMarginClient(creds, opts).openOrders({ symbol: 'X' })).rejects.toThrow(/HTTP 502/);
  });

  it('options responses keep order ids above 2^53 exact (as strings); errors too', async () => {
    reply.text = '{"orderId":4611875134427365377,"symbol":"BTC-261225-85000-C","price":"5","quantity":"0.1","createDate":1592465880683}';
    const r = (await new BinanceOptionsClient(creds, opts).getOrder({ symbol: 'BTC-261225-85000-C', orderId: '4611875134427365377' })) as Record<string, unknown>;
    expect(r.orderId).toBe('4611875134427365377');
    expect(r.createDate).toBe(1592465880683);
    expect(new URLSearchParams(query(last())).get('orderId')).toBe('4611875134427365377');
    reply = { status: 400, text: '{"code":-2013,"msg":"Order does not exist."}' };
    await expect(new BinanceOptionsClient(creds, opts).getOrder({ symbol: 'X', orderId: '1' })).rejects.toMatchObject({ code: -2013, status: 400 });
    reply = { status: 200, text: '{"code":-1022,"msg":"Signature for this request is not valid."}' };
    await expect(new BinanceOptionsClient(creds, opts).marginAccount()).rejects.toMatchObject({ code: -1022 });
  });

  it('options hosts per env (testnet = official schema server testnet.binancefuture.com)', async () => {
    expect(new BinanceOptionsClient({}, {}).baseUrl).toBe('https://eapi.binance.com');
    expect(new BinanceOptionsClient({}, { env: 'testnet' }).baseUrl).toBe('https://testnet.binancefuture.com');
    expect(OPTIONS_HOSTS.testnet.stream).toBe('wss://fstream.binancefuture.com');
  });

  it('portfolio margin refuses non-prod envs instead of calling prod; /sapi products refuse testnet', async () => {
    await expect(new BinancePortfolioMarginClient(creds, { ...opts, env: 'testnet' }).account()).rejects.toThrow(/no testnet environment/);
    await expect(new BinanceMarginClient(creds, { ...opts, env: 'testnet' }).account()).rejects.toThrow(/sapi endpoints are not available/);
    await expect(new BinanceAlgoClient(creds, { ...opts, env: 'demo' }).spotOpenOrders()).rejects.toThrow(/sapi/);
    expect(calls).toHaveLength(0);
    await new BinancePortfolioMarginClient(creds, { ...opts, env: 'testnet', baseUrl: 'http://localhost:1' }).ping();
    expect(last().url).toBe('http://localhost:1/papi/v1/ping');
  });

  it('PM syncTime uses /papi/v1/time', async () => {
    reply.text = `{"serverTime":${NOW + 1500}}`;
    const pm = new BinancePortfolioMarginClient(creds, opts);
    expect(await pm.syncTime()).toBe(1500);
    expect(last().url).toBe('https://papi.binance.com/papi/v1/time');
  });

  it('special key endpoints carry the target key as the documented apiKey param (not the header key)', async () => {
    await new BinanceMarginClient(creds, opts).specialKey({ apiKey: 'special' });
    expect(new URLSearchParams(query(last())).get('apiKey')).toBe('special');
    expect(last().headers['X-MBX-APIKEY']).toBe('k');
  });

  it('aggregate client exposes the new product clients (options shares the futures key)', () => {
    const bn = new BinanceClient({ apiKey: 'a', secretKey: 's', futures: { apiKey: 'f', secretKey: 'fs' } });
    expect(bn.margin).toBeInstanceOf(BinanceMarginClient);
    expect(bn.pm).toBeInstanceOf(BinancePortfolioMarginClient);
    expect(bn.pmPro).toBeInstanceOf(BinancePortfolioMarginProClient);
    expect(bn.algo).toBeInstanceOf(BinanceAlgoClient);
    expect(bn.convert).toBeInstanceOf(BinanceConvertClient);
    expect(bn.options).toBeInstanceOf(BinanceOptionsClient);
    expect((bn.options as unknown as { creds: { apiKey: string } }).creds.apiKey).toBe('f');
    expect((bn.margin as unknown as { creds: { apiKey: string } }).creds.apiKey).toBe('a');
  });

  it('transport errors map to BinanceApiError with the HTTP status', async () => {
    reply = { status: 429, text: '{"code":-1003,"msg":"Too many requests."}' };
    const err = await new BinanceConvertClient(creds, opts).limitOpenOrders().catch((e) => e);
    expect(err).toBeInstanceOf(BinanceApiError);
    expect(err).toMatchObject({ code: -1003, status: 429 });
  });
});

// ─── WebSocket helpers ──────────────────────────────────────────────────────

describe('binance products: stream URLs', () => {
  it('options streams route book/ticker/trade to /public and the rest to /market', () => {
    expect(optionsStreamRoute('BTC-261225-85000-C@depth10@100ms')).toBe('public');
    expect(optionsStreamRoute('btc-261225-85000-c@bookTicker')).toBe('public');
    expect(optionsStreamRoute('btcusdt@optionTicker@261225')).toBe('public');
    expect(optionsStreamRoute('btcusdt@optionTrade')).toBe('public');
    expect(optionsStreamRoute('btcusdt@optionMarkPrice')).toBe('market');
    expect(optionsStreamRoute('btcusdt@optionOpenInterest@261225')).toBe('market');
    expect(optionsStreamRoute('BTC-261225-85000-C@kline_1m')).toBe('market');
    expect(optionsStreamRoute('!index@arr')).toBe('market');
    expect(optionsStreamRoute('!optionSymbol')).toBe('market');
    expect(optionsStreamTargets(['BTC-261225-85000-C@optionTrade', 'btcusdt@optionMarkPrice', '!index@arr'])).toEqual([
      { url: 'wss://fstream.binance.com/public/stream?streams=btc-261225-85000-c@optionTrade', streams: ['btc-261225-85000-c@optionTrade'] },
      { url: 'wss://fstream.binance.com/market/stream?streams=btcusdt@optionMarkPrice/!index@arr', streams: ['btcusdt@optionMarkPrice', '!index@arr'] },
    ]);
    expect(optionsStreamTargets(['btcusdt@optionMarkPrice'], 'testnet')[0].url).toBe('wss://fstream.binancefuture.com/market/stream?streams=btcusdt@optionMarkPrice');
    expect(optionsUserStreamUrl('LK')).toBe('wss://fstream.binance.com/private/ws/LK');
  });

  it('margin / PM user data stream URLs and the listenToken subscription', () => {
    expect(marginUserStreamUrl('LK')).toBe('wss://fstream.binance.com/private/ws/LK');
    expect(marginRiskStreamUrl('LK')).toBe('wss://margin-stream.binance.com/ws/LK');
    expect(pmUserStreamUrl('LK')).toBe('wss://fstream.binance.com/pm/ws/LK');
    expect(pmProUserStreamUrl('LK')).toBe('wss://fstream.binance.com/pm-classic/ws/LK');
    expect(buildMarginListenTokenSubscribe('TOKEN', 'id1')).toEqual({ id: 'id1', method: 'userDataStream.subscribe.listenToken', params: { listenToken: 'TOKEN' } });
  });
});

// ─── Lossless JSON ──────────────────────────────────────────────────────────

describe('parseJsonLossless', () => {
  it('quotes only unsafe integers outside strings', () => {
    expect(quoteUnsafeIntegers('{"a":4611875134427365377,"b":9007199254740991,"c":-9007199254740993,"d":"4611875134427365377","e":1.5e300,"f":[12345678901234567890]}')).toBe(
      '{"a":"4611875134427365377","b":9007199254740991,"c":"-9007199254740993","d":"4611875134427365377","e":1.5e300,"f":["12345678901234567890"]}',
    );
    expect(quoteUnsafeIntegers('{"s":"a \\" 4611875134427365377 \\\\","n":4611875134427365377}')).toBe('{"s":"a \\" 4611875134427365377 \\\\","n":"4611875134427365377"}');
  });

  it('parses, passes non-JSON through, empty → null', () => {
    expect(parseJsonLossless('[{"orderId":4611875134427365377,"price":"1"}]')).toEqual([{ orderId: '4611875134427365377', price: '1' }]);
    expect(parseJsonLossless('<html>')).toBe('<html>');
    expect(parseJsonLossless('')).toBeNull();
  });
});
