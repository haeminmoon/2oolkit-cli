import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Command } from 'commander';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  bankAccountFromFlags,
  buildOrderFromFlags,
  mergeModify,
  modifyFieldsFromLiveOrder,
  parseStopType,
  previewModify,
  readMessageArg,
  registerQfexCommands,
} from '../commands';
import { FROM_LIVE_ORDER } from '../commands/order';
import { parseResolution, parseSymbol, publicClient } from '../commands/shared';
import { buildMdsMessage } from '../market-stream';
import type { QfexOrderResponse } from '../types';
import { toPlain } from '../wire';

beforeAll(() => {
  // never touch the user's real ~/.2oolkit during tests
  process.env.TOOLKIT_HOME = mkdtempSync(join(tmpdir(), 'qfex-cli-test-'));
  delete process.env.QFEX_API_KEY;
  delete process.env.QFEX_SECRET_KEY;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

async function run(args: string[]): Promise<string> {
  const out: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
  const fetchSpy = vi.fn(() => Promise.reject(new Error('network must not be used in dry runs')));
  vi.stubGlobal('fetch', fetchSpy);
  const program = new Command('2oolkit').exitOverride();
  registerQfexCommands(program.command('qfex'));
  await program.parseAsync(['node', '2oolkit', 'qfex', ...args]);
  vi.unstubAllGlobals();
  expect(fetchSpy).not.toHaveBeenCalled();
  return out.join('\n');
}

describe('qfex CLI flag mapping', () => {
  it('builder code: none unless the builderCode setting names one', () => {
    const code = '11111111-1111-4111-8111-111111111111'; // made up
    try {
      delete process.env.QFEX_BUILDER_CODE;
      expect(publicClient().builderCode).toBeUndefined(); // no code of 2oolkit's: nothing is attached by default
      // what an account wrote to switch the code off, when one was attached by default
      for (const off of ['none', 'NONE', 'off', 'false', ' none ']) {
        process.env.QFEX_BUILDER_CODE = off;
        expect(publicClient().builderCode, off).toBeUndefined();
      }
      process.env.QFEX_BUILDER_CODE = code;
      expect(publicClient().builderCode).toBe(code);
    } finally {
      delete process.env.QFEX_BUILDER_CODE;
    }
  });

  it('order create flags → add_order params (TIF defaults, market price 0)', () => {
    expect(toPlain(buildOrderFromFlags({ symbol: 'AAPL-USD', side: 'BUY', type: 'limit', qty: '0.5', price: '300.1', clientId: 'c1' }))).toEqual({
      symbol: 'AAPL-USD',
      side: 'BUY',
      order_type: 'LIMIT',
      order_time_in_force: 'GTC',
      quantity: 0.5,
      price: 300.1,
      reduce_only: false,
      client_order_id: 'c1',
    });
    const m = toPlain<Record<string, unknown>>(buildOrderFromFlags({ symbol: 'AAPL-USD', side: 'SELL', type: 'market', qty: '1', reduceOnly: true, clientId: 'm' }));
    expect(m).toMatchObject({ order_type: 'MARKET', order_time_in_force: 'IOC', price: 0, reduce_only: true });
    expect(toPlain<Record<string, unknown>>(buildOrderFromFlags({ symbol: 'A-USD', side: 'BUY', type: 'limit', qty: '1', price: '1', tif: 'fok' })).order_time_in_force).toBe(
      'FOK',
    );
    expect(() => buildOrderFromFlags({ symbol: 'A-USD', side: 'BUY', type: 'alo', qty: '1' })).toThrow(/--price/);
  });

  it('modify fills mandatory fields from the live order, flags win', () => {
    const live = { order_id: 'o1', side: 'SELL', type: 'ALO', reduce_only: true, quantity: 3, price: 210.5 } as unknown as QfexOrderResponse;
    expect(toPlain(mergeModify({ symbol: 'AAPL-USD', orderId: 'o1', price: '211' }, live))).toEqual({
      order_id: 'o1',
      symbol: 'AAPL-USD',
      side: 'SELL',
      order_type: 'ALO',
      reduce_only: true,
      quantity: 3,
      price: 211,
    });
    expect(() => mergeModify({ symbol: 'AAPL-USD', orderId: 'o1', price: '1' })).toThrow(/side/);
  });

  it('modify preview: exact payload when every mandatory field is a flag, placeholders otherwise; given values still validated', () => {
    const full = { symbol: 'AAPL-USD', orderId: 'o1', side: 'SELL' as const, type: 'alo', reduceOnly: true, qty: '2', price: '210', tp: '0' };
    expect(modifyFieldsFromLiveOrder(full)).toEqual([]);
    expect(previewModify(full)).toEqual({
      params: { order_id: 'o1', symbol: 'AAPL-USD', side: 'SELL', order_type: 'ALO', reduce_only: true, quantity: 2, price: 210, take_profit: 0 },
      fromLiveOrder: [],
    });
    const partial = previewModify({ symbol: 'AAPL-USD', orderId: 'o1', qty: '3', reduceOnly: false });
    expect(partial.fromLiveOrder).toEqual(['side', 'order_type', 'price']);
    expect(partial.params).toMatchObject({ side: FROM_LIVE_ORDER, order_type: FROM_LIVE_ORDER, price: FROM_LIVE_ORDER, quantity: 3, reduce_only: false });
    expect(() => previewModify({ symbol: 'AAPL-USD', orderId: 'o1', qty: '-1' })).toThrow(/quantity must be a positive decimal/);
  });

  it('bank-account flags map to the client params', () => {
    expect(
      bankAccountFromFlags({
        firstName: 'J',
        lastName: 'D',
        routingNumber: '1',
        bankName: 'B',
        accountNumber: '2',
        type: 'checking',
        street: '1 Main',
        street2: 'Apt 4',
        country: 'USA',
        state: 'NY',
        city: 'C',
        postalCode: '9',
      }),
    ).toEqual({
      firstName: 'J',
      lastName: 'D',
      routingNumber: '1',
      bankName: 'B',
      accountNumber: '2',
      type: 'checking',
      streetLine1: '1 Main',
      streetLine2: 'Apt 4',
      country: 'USA',
      state: 'NY',
      city: 'C',
      postalCode: '9',
    });
  });

  it('parsers', () => {
    expect(parseStopType('sl')).toBe('STOP_LOSS');
    expect(parseStopType('take-profit')).toBe('TAKE_PROFIT');
    expect(parseResolution('4h')).toBe('4HOURS');
    expect(parseResolution('15MINS')).toBe('15MINS');
    expect(() => parseResolution('2m')).toThrow();
    expect(parseSymbol('brk.b-usd')).toBe('BRK.B-USD');
    expect(() => parseSymbol('AAPL')).toThrow();
  });

  it('mds subscribe messages', () => {
    expect(buildMdsMessage('subscribe', { channels: ['candle'], symbols: ['AAPL-USD'], intervals: ['1MIN'] })).toEqual({
      type: 'subscribe',
      channels: ['candle'],
      symbols: ['AAPL-USD'],
      intervals: ['1MIN'],
    });
    expect(buildMdsMessage('subscribe', { channels: ['market_stats'] })).toEqual({ type: 'subscribe', channels: ['market_stats'] });
    expect(buildMdsMessage('unsubscribe', { channels: ['level2'], sigFigs: [1] })).toEqual({ type: 'unsubscribe', channels: ['level2'], symbols: ['*'], sig_figs: [1] });
  });
});

describe('qfex CLI dry runs (no credentials, no network)', () => {
  it('order create prints the exact add_order payload and exits 0', async () => {
    const out = await run(['order', 'create', '-s', 'aapl-usd', '--side', 'buy', '-q', '0.010', '-p', '300.00', '--client-id', 'dry-1', '--no-validate', '--json']);
    const preview = JSON.parse(out);
    expect(preview).toMatchObject({ dryRun: true, exchange: 'qfex', action: 'order.create' });
    expect(preview.request).toEqual({
      type: 'add_order',
      params: { symbol: 'AAPL-USD', side: 'BUY', order_type: 'LIMIT', order_time_in_force: 'GTC', quantity: 0.01, price: 300, reduce_only: false, client_order_id: 'dry-1' },
    });
    expect(process.exitCode).toBeUndefined();
  });

  it('cancel / cancel-all / stop / twap / leverage / transfer / withdraw previews', async () => {
    expect(await run(['order', 'cancel', '-s', 'AAPL-USD', '--client-id', 'c-9'])).toContain('"cancel_order_id_type": "client_order_id"');
    expect(await run(['order', 'cancel-all', '-s', 'AAPL-USD'])).toContain('cancel_all_orders');
    expect(await run(['stop', 'create', '-s', 'AAPL-USD', '--side', 'sell', '-t', 'tp', '--trigger-price', '400', '-q', '1', '--no-validate'])).toContain(
      '"order_type": "TAKE_PROFIT"',
    );
    expect(await run(['twap', 'cancel', '-s', 'AAPL-USD', '--twap-id', 'tw-1'])).toContain('"cancel_order_id_type": "twap_id"');
    expect(await run(['position', 'set-leverage', '-s', 'AAPL-USD', '-l', '5'])).toContain('/user/leverage');
    expect(await run(['position', 'close', 'AAPL-USD'])).toContain('close_position');
    const t = await run(['wallet', 'transfer', '--from', '11111111-1111-4111-8111-111111111111', '--to', '22222222-2222-4222-8222-222222222222', '--amount', '5']);
    expect(t).toContain('src_account_id');
    expect(await run(['wallet', 'withdraw', '--amount', '10', '--address', '0xabc', '-n', 'TRON'])).toContain('"network": "TRON"');
    expect(await run(['raw-ws', 'add_order', '--params', '{"symbol":"AAPL-USD"}'])).toContain('DRY RUN');
    expect(await run(['raw', 'POST', '/user/margin-mode', '--params', '{"symbol":"AAPL-USD","margin_mode":"cross"}', '--private'])).toContain('DRY RUN');
  });

  it('order modify previews WITHOUT opening the trade WebSocket: missing mandatory fields are placeholders', async () => {
    const out = JSON.parse(await run(['order', 'modify', '-s', 'AAPL-USD', '--order-id', 'o-1', '-p', '201.50', '--json']));
    expect(out.request).toEqual({
      type: 'modify_order',
      params: {
        order_id: 'o-1',
        symbol: 'AAPL-USD',
        side: FROM_LIVE_ORDER,
        order_type: FROM_LIVE_ORDER,
        reduce_only: FROM_LIVE_ORDER,
        quantity: FROM_LIVE_ORDER,
        price: 201.5,
      },
    });
    expect(out.note).toMatch(/side, order_type, reduce_only, quantity are read from the live order \(get_order\)/);
    expect(process.exitCode).toBeUndefined();
  });

  it('builder-code-create: bps bounds checked on the flags; preview shows the exact body', async () => {
    const bad = await run(['account', 'builder-code-create', '--qfex-bps', '4999', '--builder-bps', '0']).catch((e: Error) => e.message);
    expect(String(bad)).toMatch(/qfex-bps must be an integer 5000-10000/);
    const out = JSON.parse(await run(['account', 'builder-code-create', '--qfex-bps', '5000', '--builder-bps', '3000', '--json']));
    expect(out.request).toEqual({ method: 'POST', path: '/user/builder-code', body: { qfex_fee_share_bps: 5000, builder_fee_share_bps: 3000 } });
    const sum = await run(['account', 'builder-code-create', '--qfex-bps', '9000', '--builder-bps', '2000']);
    expect(sum).toMatch(/<= 10000/);
  });

  it('USD funding previews: bank account (account/routing numbers masked), fiat withdraw, remove', async () => {
    const add = JSON.parse(
      await run([
        'wallet', 'bank-account-add', '--first-name', 'Jane', '--last-name', 'Doe', '--routing-number', '123456789', '--bank-name', 'Example Bank',
        '--account-number', '000123456789', '-t', 'savings', '--street', '100 Main Street', '--country', 'USA', '--state', 'NY', '--city', 'New York',
        '--postal-code', '10001', '--json',
      ]),
    );
    expect(add.request.body).toMatchObject({ account_number: '***', routing_number: '***', type: 'savings', street_line_1: '100 Main Street', country: 'USA' });
    expect(add.request).toMatchObject({ method: 'POST', host: 'banker', path: '/bank-account', query: { currency: 'usd' } });
    const fw = JSON.parse(await run(['wallet', 'fiat-withdraw', '--amount', '10', '--bank-account', '33333333-3333-4333-8333-333333333333', '--json']));
    expect(fw.request.body).toEqual({ amount: 10, currency: 'usd', payment_rail: 'ach_push', account_id: '33333333-3333-4333-8333-333333333333' });
    expect(await run(['wallet', 'fiat-withdraw', '--amount', '9', '--bank-account', '33333333-3333-4333-8333-333333333333'])).toMatch(/>= 10/);
    expect(await run(['wallet', 'bank-account-remove', '--id', '33333333-3333-4333-8333-333333333333'])).toContain('"method": "DELETE"');
  });

  it('builder wallet-key-create reads the multi-line message from @file and previews the documented body', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qfex-msg-'));
    const message = `www.qfex.com wants you to sign in with your Ethereum account:\n0x${'1'.repeat(40)}\n\nAuthorize QFEX to create a trading API key.`;
    writeFileSync(join(dir, 'msg.txt'), `${message}\n`);
    const signature = '0x' + 'cd'.repeat(65);
    const out = JSON.parse(await run(['builder', 'wallet-key-create', '--message', `@${join(dir, 'msg.txt')}`, '--signature', signature, '--json']));
    expect(out.request).toEqual({ method: 'POST', path: '/builder/web3/api-key', body: { message, signature } });
    expect(readMessageArg('plain text')).toBe('plain text');
  });

  it('raw and raw-ws are write commands (swept by the dry-run test); market holidays validates --market', async () => {
    const program = new Command('2oolkit');
    registerQfexCommands(program.command('qfex'));
    const qfex = program.commands[0];
    for (const name of ['raw', 'raw-ws']) expect(qfex.commands.find((c) => c.name() === name)?.description()).toContain('dry run unless --yes');
    const err = await run(['market', 'holidays', '--from', '2026-01-01', '--to', '2026-02-01', '--market', 'uk']).catch((e: Error) => e.message);
    expect(String(err)).toMatch(/market must be one of: us_equities/);
  });

  it('invalid flags fail before anything is sent', async () => {
    const out = await run(['order', 'create', '-s', 'AAPL-USD', '--side', 'buy', '-t', 'alo', '-q', '1', '-p', '1', '--tif', 'ioc', '--no-validate']);
    expect(out).toMatch(/ALO \(post-only\) orders must be GTC/);
    expect(process.exitCode).toBe(1);
  });

  it('private reads without credentials give an actionable error', async () => {
    const out = await run(['account', 'balance']);
    expect(out).toMatch(/missing credentials: apiKey/);
    expect(process.exitCode).toBe(1);
  });
});
