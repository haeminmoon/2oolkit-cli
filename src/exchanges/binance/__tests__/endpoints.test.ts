import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BinanceCoinmClient } from '../coinm';
import { BinanceFuturesClient } from '../futures';
import { BinanceSpotClient } from '../spot';
import { BinanceSubAccountClient } from '../subaccount';
import { BinanceWalletClient } from '../wallet';

/**
 * Every client method is annotated `/** METHOD /path — … *\/` from the docs. Call each one (fetch stubbed) and
 * check that the request it sends uses that method and path, and that its auth matches: signed methods carry
 * timestamp + signature + API key, keyed methods only the API key, public methods neither.
 */

const creds = { apiKey: 'k', secretKey: 's' };
const opts = { now: () => 1700000000000 };
let calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];

beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => vi.unstubAllGlobals());

interface Annotated {
  fn: string;
  method: string;
  path: string;
  security: 'SIGNED' | 'SIGNED_BODY' | 'KEY' | 'MARKET_DATA' | 'NONE';
}

function annotations(file: string): Annotated[] {
  const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf-8');
  const out: Annotated[] = [];
  // single-line `/** GET /path — … */` or multi-line `/**\n * GET /path — …\n */` directly above the method
  const re = /\/\*\*\s*(?:\n\s*\*\s*)?(GET|POST|PUT|DELETE) (\/\S+)(?:(?!\*\/)[\s\S])*\*\/\n\s+(\w+)\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const body = src.slice(m.index, src.indexOf('\n  }', m.index));
    const security = /this\.signedBody[<(]/.test(body)
      ? 'SIGNED_BODY'
      : /this\.signed[<(]/.test(body)
        ? 'SIGNED'
        : /this\.keyed[<(]/.test(body)
          ? 'KEY'
          : /this\.marketData[<(]/.test(body)
            ? 'MARKET_DATA'
            : 'NONE';
    out.push({ fn: m[3], method: m[1], path: m[2], security });
  }
  return out;
}

const products: Array<[string, () => object]> = [
  ['spot.ts', () => new BinanceSpotClient(creds, opts)],
  ['futures.ts', () => new BinanceFuturesClient(creds, opts)],
  ['coinm.ts', () => new BinanceCoinmClient(creds, opts)],
  ['wallet.ts', () => new BinanceWalletClient(creds, opts)],
  ['subaccount.ts', () => new BinanceSubAccountClient(creds, opts)],
];

describe('binance: every method sends its documented endpoint', () => {
  for (const [file, make] of products) {
    const list = annotations(file);
    it(`${file}: ${list.length} annotated methods`, async () => {
      expect(list.length).toBeGreaterThan(20);
      const client = make() as Record<string, (p?: unknown) => Promise<unknown>>;
      for (const a of list) {
        calls = [];
        await client[a.fn]({ symbol: 'BTCUSDT', orderArgs: [] });
        expect(calls, a.fn).toHaveLength(1);
        const url = new URL(calls[0].url);
        expect(`${calls[0].method} ${url.pathname}`, a.fn).toBe(`${a.method} ${a.path}`);
        const signedQuery = url.searchParams.has('signature') && url.searchParams.has('timestamp');
        const signedBody = url.searchParams.has('timestamp') && /(^|&)signature=/.test(calls[0].body ?? '');
        expect({ fn: a.fn, signed: signedQuery || signedBody, inBody: signedBody, key: calls[0].headers['X-MBX-APIKEY'] === 'k' }).toEqual({
          fn: a.fn,
          signed: a.security === 'SIGNED' || a.security === 'SIGNED_BODY',
          inBody: a.security === 'SIGNED_BODY',
          key: a.security !== 'NONE',
        });
      }
    });
  }

  it('MARKET_DATA endpoints send the key when configured and stay anonymous without one', async () => {
    await new BinanceSpotClient(creds, opts).historicalBlockTrades({ symbol: 'BTCUSDT', fromId: 1 });
    expect(calls[0].headers['X-MBX-APIKEY']).toBe('k');
    expect(calls[0].url).not.toMatch(/signature=/);
    calls = [];
    await new BinanceFuturesClient({}, opts).topLongShortAccountRatio({ symbol: 'BTCUSDT', period: '1h' });
    expect(calls[0].headers['X-MBX-APIKEY']).toBeUndefined();
  });

  it('annotation counts per product (documents the implemented surface)', () => {
    const counts = Object.fromEntries(products.map(([f]) => [f, annotations(f).length]));
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBeGreaterThan(250);
  });
});
