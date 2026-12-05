import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Command } from 'commander';
import nacl from 'tweetnacl';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerVariationalCommands } from '../commands';
import { canonicalString } from '../signing';

/**
 * Commander-level tests: CLI flags → exact HTTP request (method, host, path, query, body, signature).
 * fetch is mocked; nothing leaves the process. The key is the published offline vector (controls nothing).
 */
const SEED = '0x3333333333333333333333333333333333333333333333333333333333333333';
const PUBLIC_KEY = '0x17cb79fb2b4120f2b1ec65e4198d6e08b28e813feb01e4a400839b85e18080ce';
const MAINNET = 'https://api.omni.variational.io';
const TESTNET = 'https://api.omni.testnet.variational.io';
const STATS = 'https://omni-client-api.prod.ap-northeast-1.variational.io';
const UUID = '0b5c6a7e-1111-4222-8333-944445555666';

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
let calls: Call[] = [];
let out: string[] = [];

beforeAll(() => {
  process.env.TOOLKIT_HOME = mkdtempSync(join(tmpdir(), 'variational-cli-test-'));
});

beforeEach(() => {
  process.env.VARIATIONAL_API_SECRET = SEED;
  delete process.env.VARIATIONAL_API_KEY;
  delete process.env.VARIATIONAL_ENV;
  calls = [];
  out = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.map(String).join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void out.push(a.map(String).join(' ')));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, method: init.method as string, headers: init.headers as Record<string, string>, body: init.body as string | undefined });
      const body = init.method === 'POST' ? { placed: [] } : /\/batch/.test(url) ? { canceled: [] } : { results: [] };
      return new Response(JSON.stringify(body), { status: init.method === 'POST' ? 202 : 200, headers: { 'content-type': 'application/json' } });
    }),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.VARIATIONAL_API_SECRET;
  process.exitCode = undefined;
});

async function cli(...args: string[]): Promise<string> {
  const program = new Command('2oolkit').exitOverride().configureOutput({ writeOut: (s) => void out.push(s), writeErr: (s) => void out.push(s) });
  registerVariationalCommands(program.command('variational'));
  try {
    await program.parseAsync(['node', '2oolkit', 'variational', ...args, '--json']);
  } catch (err) {
    // commander's own argument errors (option parsers) surface as CommanderError with exitOverride
    out.push((err as Error).message);
  }
  return out.join('\n');
}

/** Rebuild the canonical string from what was put on the wire and verify the signature independently. */
function verified(c: Call, env: string): boolean {
  const u = new URL(c.url);
  const canonical = canonicalString({
    environment: env,
    publicKey: c.headers['x-variational-key'],
    timestampMs: c.headers['x-request-timestamp-ms'],
    method: c.method,
    pathAndQuery: c.url.slice(u.origin.length),
    body: c.body ?? '',
  });
  return nacl.sign.detached.verify(
    Buffer.from(canonical, 'utf8'),
    Buffer.from(c.headers['x-variational-signature'].slice(2), 'hex'),
    Buffer.from(c.headers['x-variational-key'].slice(2), 'hex'),
  );
}

describe('variational CLI — write commands', () => {
  it('order create without --yes prints the native body and sends nothing', async () => {
    const text = await cli('order', 'create', '-s', 'BTC-PERP', '--side', 'buy', '-t', 'market', '-q', '0.001', '--max-slippage', '0.01', '--client-id', 'bot-1');
    expect(calls).toHaveLength(0);
    const preview = JSON.parse(text);
    expect(preview).toMatchObject({ dryRun: true, action: 'order.create' });
    expect(preview.request).toEqual({ type: 'market', symbol: 'BTC-PERP', side: 'buy', client_order_id: 'bot-1', size: '0.001', max_slippage: '0.01' });
  });

  it('order create --yes posts exactly the previewed body, signed for mainnet', async () => {
    await cli(
      'order', 'create', '-s', 'BTC-PERP', '--side', 'sell', '-t', 'limit', '-q', '0.5', '-p', '50000', '--trigger-by', 'quote',
      '--max-slippage', 'none', '--client-id', 'my-bot:0002', '--reduce-only', '--sl', '52000', '--sl-size', 'position', '--yes',
    );
    expect(calls).toHaveLength(1);
    const c = calls[0];
    expect(`${c.method} ${c.url}`).toBe(`POST ${MAINNET}/v1/orders`);
    expect(c.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(c.body!)).toEqual({
      type: 'limit',
      symbol: 'BTC-PERP',
      side: 'sell',
      client_order_id: 'my-bot:0002',
      size: '0.5',
      price: '50000',
      trigger_by: 'quote',
      max_slippage: null,
      reduce_only: true,
      stop_loss: { trigger_price: '52000', trigger_by: 'mark', max_slippage: null, size: 'position' },
    });
    expect(c.headers['x-variational-key']).toBe(PUBLIC_KEY);
    expect(verified(c, 'mainnet')).toBe(true);
  });

  it('a generated client_order_id is a UUID that fits the 36-char limit', async () => {
    const preview = JSON.parse(await cli('order', 'create', '-s', 'ETH-PERP', '--side', 'buy', '-t', 'take_profit', '-q', 'position', '--trigger-price', '4000', '--max-slippage', '0.02'));
    expect(preview.request.client_order_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(preview.request).toMatchObject({ type: 'take_profit', size: 'position', trigger_price: '4000', trigger_by: 'mark', max_slippage: '0.02' });
  });

  it('limit orders without --trigger-by are refused before anything is sent', async () => {
    await cli('order', 'create', '-s', 'BTC-PERP', '--side', 'buy', '-t', 'limit', '-q', '1', '-p', '1000', '--max-slippage', '0.01', '--yes');
    expect(calls).toHaveLength(0);
    expect(process.exitCode).toBe(1);
    expect(out.join('\n')).toMatch(/--trigger-by/);
  });

  it('order cancel maps --order-id / --client-id to the DELETE query; --env after the subcommand selects testnet', async () => {
    expect(JSON.parse(await cli('order', 'cancel', '--order-id', UUID)).request).toEqual({ method: 'DELETE', path: '/v1/orders', query: { order_id: UUID } });
    expect(calls).toHaveLength(0);
    out = [];
    await cli('order', 'cancel', '--client-id', 'my-bot:0001', '--env', 'testnet', '--yes');
    expect(`${calls[0].method} ${calls[0].url}`).toBe(`DELETE ${TESTNET}/v1/orders?client_order_id=my-bot%3A0001`);
    expect(calls[0].body).toBeUndefined();
    expect(verified(calls[0], 'testnet')).toBe(true);
  });

  it('order cancel refuses a non-UUID order id and a missing selector', async () => {
    await cli('order', 'cancel', '--order-id', '12345', '--yes');
    expect(calls).toHaveLength(0);
    expect(out.join('\n')).toMatch(/UUID/);
    out = [];
    await cli('order', 'cancel', '--yes');
    expect(calls).toHaveLength(0);
    expect(out.join('\n')).toMatch(/exactly one of --order-id or --client-id/);
  });

  it('order cancel-all maps --all and --symbol', async () => {
    await cli('order', 'cancel-all', '--all', '--yes');
    await cli('order', 'cancel-all', '-s', 'BTC-PERP', '--yes');
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([`DELETE ${MAINNET}/v1/orders/batch?all=true`, `DELETE ${MAINNET}/v1/orders/batch?symbol=BTC-PERP`]);
    for (const c of calls) expect(verified(c, 'mainnet')).toBe(true);
  });

  it('raw non-GET is a dry run unless --yes; with --private it is signed over the exact bytes', async () => {
    const preview = JSON.parse(await cli('raw', 'post', '/v1/orders', '--params', '{"type":"market","symbol":"BTC-PERP","side":"buy","size":"0.001","max_slippage":"0.01"}', '--private'));
    expect(calls).toHaveLength(0);
    expect(preview).toMatchObject({ dryRun: true, action: 'raw', request: { method: 'POST', path: '/v1/orders', signed: true } });
    out = [];
    await cli('raw', 'POST', '/v1/orders', '--params', '{"type":"market","symbol":"BTC-PERP","side":"buy","size":"0.001","max_slippage":"0.01"}', '--private', '--env', 'testnet', '--yes');
    expect(calls[0].body).toBe('{"type":"market","symbol":"BTC-PERP","side":"buy","size":"0.001","max_slippage":"0.01"}');
    expect(verified(calls[0], 'testnet')).toBe(true);
  });
});

describe('variational CLI — reads', () => {
  it('maps every signed read to its documented route', async () => {
    const run = [
      ['market', 'instruments'],
      ['market', 'instrument', 'btc-perp'],
      ['market', 'tickers'],
      ['market', 'ticker', 'BTC-PERP'],
      ['account', 'summary'],
      ['account', 'balance'],
      ['position', 'list'],
      ['position', 'get', 'ETH-PERP'],
      ['order', 'list', '-s', 'BTC-PERP'],
      ['order', 'list', '--client-id', 'my-bot:0001'],
      ['order', 'get', UUID],
      ['order', 'history', '-s', 'BTC-PERP', '--start', '1790000000000', '--end', '1790000100000', '--limit', '500', '--cursor', 'abc='],
      ['order', 'fills', '--limit', '1'],
      ['api', 'status'],
      ['api', 'openapi'],
    ];
    for (const args of run) await cli(...args);
    expect(calls.map((c) => `${c.method} ${c.url.slice(MAINNET.length)}`)).toEqual([
      'GET /v1/instruments',
      'GET /v1/instruments/btc-perp',
      'GET /v1/tickers',
      'GET /v1/tickers/BTC-PERP',
      'GET /v1/account',
      'GET /v1/account',
      'GET /v1/positions',
      'GET /v1/positions/ETH-PERP',
      'GET /v1/orders?symbol=BTC-PERP',
      'GET /v1/orders?client_order_id=my-bot%3A0001',
      `GET /v1/orders/${UUID}`,
      'GET /v1/orders/history?symbol=BTC-PERP&start=1790000000000&end=1790000100000&limit=500&cursor=abc%3D',
      'GET /v1/fills?limit=1',
      'GET /v1/status',
      'GET /v1/openapi.json',
    ]);
    for (const c of calls) expect(verified(c, 'mainnet')).toBe(true);
  });

  it('VARIATIONAL_ENV=testnet signs with "testnet" on the testnet host', async () => {
    process.env.VARIATIONAL_ENV = 'testnet';
    await cli('api', 'status');
    expect(calls[0].url).toBe(`${TESTNET}/v1/status`);
    expect(verified(calls[0], 'testnet')).toBe(true);
    expect(verified(calls[0], 'mainnet')).toBe(false);
  });

  it('validates read flags locally', async () => {
    await cli('order', 'fills', '--limit', '501');
    await cli('order', 'history', '--start', '2026-12-02', '--end', '2026-12-01');
    await cli('order', 'list', '-s', 'BTC-PERP', '--client-id', 'x');
    await cli('order', 'get', 'not-a-uuid');
    expect(calls).toHaveLength(0);
    const text = out.join('\n');
    expect(text).toMatch(/limit must be between 1 and 500/);
    expect(text).toMatch(/--end cannot be earlier than --start/);
    expect(text).toMatch(/cannot be combined/);
    expect(text).toMatch(/UUID/);
  });

  it('raw GET /metadata/* goes unsigned to the legacy stats host; raw GET /v1 is unsigned unless --private', async () => {
    await cli('raw', 'GET', '/metadata/v2/stats');
    await cli('raw', 'GET', '/v1/status', '--env', 'testnet');
    await cli('raw', 'GET', '/v1/orders', '--params', '{"symbol":"BTC-PERP"}', '--private');
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([`GET ${STATS}/metadata/v2/stats`, `GET ${TESTNET}/v1/status`, `GET ${MAINNET}/v1/orders?symbol=BTC-PERP`]);
    expect(calls[0].headers['x-variational-key']).toBeUndefined();
    expect(calls[1].headers['x-variational-key']).toBeUndefined();
    expect(verified(calls[2], 'mainnet')).toBe(true);
  });

  it('signed commands need apiSecret', async () => {
    delete process.env.VARIATIONAL_API_SECRET;
    await cli('account', 'summary');
    expect(calls).toHaveLength(0);
    expect(process.exitCode).toBe(1);
  });
});
