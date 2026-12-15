import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import bs58 from 'bs58';
import { Command } from 'commander';
import nacl from 'tweetnacl';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { exchange } from '..';
import { autoLendValue } from '../commands/account';
import { ActionableError, ExchangeError } from '../../../core/errors';
import { approvalProblem, builderUses, resolveBuilder, withBuilderHint } from '../commands/context';
import { candleWindow } from '../commands/market';
import { batchWithBuilder, orderCreateSpec, parseBatchActions, strategyParamsFromOpts } from '../commands/order';
import { printCreateSpec } from '../commands/print';
import { closePositionSpec } from '../commands/position';
import { buildRawRequest } from '../commands/raw';
import { isErrorFrame } from '../commands/stream';
import { withdrawSpec } from '../commands/wallet';

const SECRET = bs58.encode(nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(1)).secretKey);
const ENV_KEYS = [
  'PACIFICA_WALLET_PRIVATE_KEY',
  'PACIFICA_WALLET_ADDRESS',
  'PACIFICA_AGENT_PRIVATE_KEY',
  'PACIFICA_API_KEY',
  'PACIFICA_ENV',
  'PACIFICA_BUILDER_CODE',
  'PACIFICA_BUILDER_FEE_RATE',
  'PACIFICA_BUILDER_MAX_FEE_RATE',
  'PACIFICA_SOLANA_RPC_URL',
];
const saved: Record<string, string | undefined> = {};
let home: string;

beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'pacifica-test-'));
  saved.TOOLKIT_HOME = process.env.TOOLKIT_HOME;
  process.env.TOOLKIT_HOME = home;
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a process that was just stopped may hold its folder a moment longer (Windows)
});
beforeEach(() => {
  delete process.env.PACIFICA_BUILDER_CODE;
  delete process.env.PACIFICA_BUILDER_FEE_RATE;
  delete process.env.PACIFICA_BUILDER_MAX_FEE_RATE;
  delete process.env.PACIFICA_WALLET_PRIVATE_KEY;
});

describe('pacifica CLI → payload mapping', () => {
  it('order create: limit vs market', () => {
    expect(orderCreateSpec({ symbol: 'BTC', side: 'bid', type: 'limit', qty: '0.1', price: '50000', tif: 'ALO', builderCode: null })).toEqual({
      path: '/orders/create',
      type: 'create_order',
      data: { symbol: 'BTC', price: '50000', amount: '0.1', side: 'bid', tif: 'ALO', reduce_only: false },
    });
    expect(
      orderCreateSpec({ symbol: 'ETH', side: 'ask', type: 'market', qty: '1', slippage: '1', reduceOnly: true, builderCode: 'MYCODE' }).data,
    ).toEqual({ symbol: 'ETH', amount: '1', side: 'ask', slippage_percent: '1', reduce_only: true, builder_code: 'MYCODE' });
    expect(() => orderCreateSpec({ symbol: 'BTC', side: 'bid', type: 'limit', qty: '1' })).toThrow(/--price/);
    expect(() => orderCreateSpec({ symbol: 'BTC', side: 'bid', type: 'market', qty: '1', price: '1' })).toThrow(/no --price/);
  });

  it('builder code resolution: none by default; the setting, an override, a switch-off, the spot skip', () => {
    // nothing is attached unless the account names a code
    expect(resolveBuilder({}, 'BTC')).toEqual({ builderCode: null });
    expect(resolveBuilder({}, 'SOL-USDC')).toEqual({ builderCode: null });
    expect(resolveBuilder({ builderCode: false }, 'BTC')).toEqual({ builderCode: null });
    expect(resolveBuilder({ builderCode: 'OTHER', feeRate: '0' }, 'BTC')).toEqual({ builderCode: 'OTHER', feeRate: '0' });
    expect(() => resolveBuilder({ feeRate: '0.0001' }, 'BTC')).toThrow(/needs a builder code/); // a rate with no code to go with
    // `--builder-code none` is `--no-builder-code`: the word never goes out as a code
    expect(resolveBuilder({ builderCode: 'none' }, 'BTC')).toEqual({ builderCode: null });
    expect(resolveBuilder({ builderCode: ' OTHER ' }, 'BTC')).toEqual({ builderCode: 'OTHER', feeRate: undefined });
    expect(() => resolveBuilder({ builderCode: 'none', feeRate: '0.0001' }, 'BTC')).toThrow(/needs a builder code/);
    // a code of the account's own keeps its own default rate; the rate setting overrides it
    process.env.PACIFICA_BUILDER_CODE = ' MINE '; // spaces around a value from the environment are not part of the code
    expect(resolveBuilder({}, 'BTC')).toEqual({ builderCode: 'MINE', feeRate: undefined });
    expect(resolveBuilder({}, 'SOL-USDC')).toEqual({ builderCode: null }); // spot: builder codes are rejected there
    process.env.PACIFICA_BUILDER_FEE_RATE = '0.0003';
    expect(resolveBuilder({}, 'BTC')).toEqual({ builderCode: 'MINE', feeRate: '0.0003' });
    // A rate setting that cannot be read stops the order it would go into, and only that: an order with a rate of
    // its own, an order on spot (no code there) and an order without a code never look at it.
    for (const bad of ['abc', '1bp', '1e-4', '.0001', '-0.0001', '1', '5', '0.01%']) {
      process.env.PACIFICA_BUILDER_FEE_RATE = bad;
      expect(() => resolveBuilder({}, 'BTC'), bad).toThrow(/builderFeeRate setting is not a fee rate/);
      expect(resolveBuilder({ feeRate: '0.0002' }, 'BTC'), bad).toEqual({ builderCode: 'MINE', feeRate: '0.0002' });
      expect(resolveBuilder({}, 'SOL-USDC'), bad).toEqual({ builderCode: null });
      expect(resolveBuilder({ builderCode: false }, 'BTC'), bad).toEqual({ builderCode: null });
    }
    // the hint says where the value is: here it comes from the environment, so `config set` would not change it
    const fromEnv = (() => {
      try {
        resolveBuilder({}, 'BTC');
      } catch (e) {
        return e as ActionableError;
      }
    })();
    expect(fromEnv?.hint).toContain('environment variable PACIFICA_BUILDER_FEE_RATE');
    process.env.PACIFICA_BUILDER_FEE_RATE = '0';
    expect(resolveBuilder({}, 'BTC')).toEqual({ builderCode: 'MINE', feeRate: '0' });
    delete process.env.PACIFICA_BUILDER_FEE_RATE;
    // what an account wrote to switch a code off, when one was attached by default, still means "none"
    for (const off of ['none', 'NONE', ' none ', 'off', 'false', '0', '-']) {
      process.env.PACIFICA_BUILDER_CODE = off;
      expect(resolveBuilder({}, 'BTC'), off).toEqual({ builderCode: null });
    }
    // and without a code a rate setting is not looked at, whatever it holds
    process.env.PACIFICA_BUILDER_FEE_RATE = 'abc';
    expect(resolveBuilder({}, 'BTC')).toEqual({ builderCode: null });
  });

  it('position close flips the side and is reduce-only', () => {
    const s = closePositionSpec({ symbol: 'BTC', side: 'bid', amount: '0.5' }, { builderCode: null });
    expect(s.data).toEqual({ symbol: 'BTC', amount: '0.5', side: 'ask', slippage_percent: '0.5', reduce_only: true });
    expect(() => closePositionSpec({ symbol: 'BTC', side: 'ask', amount: '0.5' }, { qty: '1' })).toThrow(/exceeds/);
  });

  it('withdraw: auto idempotency key with a TOTP proof; spot variant', () => {
    const s = withdrawSpec({ amount: '10', totp: '123456' });
    expect(s.data.idempotency_key).toMatch(/^[0-9a-f-]{36}$/);
    expect(s.unsigned).toEqual({ two_factor: { type: 'totp', code: '123456' } });
    expect(withdrawSpec({ amount: '1', symbol: 'SOL' })).toEqual({
      path: '/account/spot_asset/withdraw',
      type: 'withdraw_spot_asset',
      data: { symbol: 'SOL', amount: '1' },
    });
  });

  it('batch JSON parsing validates types', () => {
    expect(parseBatchActions([{ type: 'Cancel', data: { symbol: 'BTC', order_id: 1 } }])).toEqual([
      { type: 'Cancel', data: { symbol: 'BTC', order_id: 1 } },
    ]);
    expect(() => parseBatchActions([{ type: 'cancel', data: {} }])).toThrow(/type must be/);
    expect(() => parseBatchActions({})).toThrow(/array/);
  });

  it('strategy params from JSON', () => {
    expect(strategyParamsFromOpts({ type: 'trailing_stop', params: '{"symbol":"BTC"}', expires: 5 })).toEqual({
      strategyType: 'trailing_stop',
      params: { symbol: 'BTC' },
      scheduledStartAt: undefined,
      scheduledEndAt: undefined,
      expiresAt: 5,
    });
    expect(() => strategyParamsFromOpts({ type: 'oco', params: '[1]' })).toThrow(/object/);
  });

  it('raw: GET query, POST signed with looked-up type, unknown type needs --type', () => {
    expect(buildRawRequest('get', '/api/v1/book', { params: { symbol: 'BTC' } })).toEqual({ method: 'GET', path: '/book', params: { symbol: 'BTC' } });
    expect(buildRawRequest('POST', 'account/margin', { params: { symbol: 'BTC', is_isolated: true }, private: true }).spec).toEqual({
      path: '/account/margin',
      type: 'update_margin_mode',
      data: { symbol: 'BTC', is_isolated: true },
      unsigned: undefined,
    });
    expect(() => buildRawRequest('POST', '/new/thing', { private: true })).toThrow(/operation type/);
    expect(buildRawRequest('POST', '/new/thing', { private: true, type: 'new_thing' }).spec?.type).toBe('new_thing');
    expect(() => buildRawRequest('DELETE', '/x', {})).toThrow(/GET and POST/);
  });

  it('candle window aligns the start to a candle boundary', () => {
    const now = 1796378530000;
    const w = candleWindow({ interval: '1h', limit: 3 }, now);
    expect(w.startTime).toBe(Math.floor(now / 3_600_000) * 3_600_000 - 2 * 3_600_000);
    expect(w.endTime).toBeUndefined();
    expect(() => candleWindow({ interval: '1h', start: 10, end: 5 })).toThrow(/before/);
  });

  it('stream error frames (both server formats) vs data frames', () => {
    expect(isErrorFrame({ code: 400, err: 'Invalid subscription parameters.', t: 1 })).toBe(true);
    expect(isErrorFrame({ error: 'Symbol not found' })).toBe(true);
    expect(isErrorFrame({ channel: 'bbo', data: {} })).toBe(false);
    expect(isErrorFrame({ channel: 'account_info', data: { code: 503, error: 'unavailable' } })).toBe(false);
  });

  it('auto-lend states', () => {
    expect(autoLendValue('enabled')).toBe(false);
    expect(autoLendValue('disabled')).toBe(true);
    expect(autoLendValue('default')).toBeNull();
    expect(() => autoLendValue('on')).toThrow(/enabled, disabled, default/);
  });

  it('batch: no builder code is added by default; the setting adds it to Create/CreateMarket/SetPositionTpsl, not to spot, cancels or explicit codes', () => {
    const actions = parseBatchActions([
      { type: 'Create', data: { symbol: 'BTC', price: '1', amount: '1', side: 'bid', tif: 'ALO', reduce_only: false } },
      { type: 'CreateMarket', data: { symbol: 'SOL-USDC', amount: '1', side: 'bid', slippage_percent: '0.5', reduce_only: false } },
      { type: 'Cancel', data: { symbol: 'BTC', order_id: 1 } },
      { type: 'SetPositionTpsl', data: { symbol: 'ETH', side: 'ask', take_profit: { stop_price: '1' }, builder_code: 'MINE' } },
    ]);
    type Out = Array<{ data: Record<string, unknown> }>;
    // by default only the code written into the batch itself is there
    const plain = batchWithBuilder(actions, {}) as Out;
    expect(plain.map((a) => a.data.builder_code)).toEqual([undefined, undefined, undefined, 'MINE']);
    expect(plain[0].data).not.toHaveProperty('fee_rate');
    expect(() => batchWithBuilder(actions, { feeRate: '0' })).toThrow(/needs a builder code/);
    // an account that uses a code of its own
    process.env.PACIFICA_BUILDER_CODE = 'OURS';
    const out = batchWithBuilder(actions, {}) as Out;
    expect(out.map((a) => a.data.builder_code)).toEqual(['OURS', undefined, undefined, 'MINE']);
    const rated = batchWithBuilder(actions, { feeRate: '0' }) as Out;
    expect(rated[0].data).toMatchObject({ builder_code: 'OURS', fee_rate: '0' });
    expect((batchWithBuilder(actions, { builderCode: false }) as Out)[0].data.builder_code).toBeUndefined();
    expect(builderUses(out.map((a) => a.data))).toEqual([{ code: 'OURS', feeRate: undefined }, { code: 'MINE', feeRate: undefined }]); // each code keeps its own rate
  });

  it('print create: flags → deposit_to_game data', () => {
    expect(
      printCreateSpec({ game: 'BTC_7D', amount: '100', direction: 'long', strike: '80000', leverage: '3', segments: 4, builderCode: 'MYCODE' }),
    ).toEqual({
      path: '/game/deposit',
      type: 'deposit_to_game',
      data: { game: 'BTC_7D', deposit_amount: '100', direction: 0, strike_price: '80000', leverage: '3', total_segments: 4, builder_code: 'MYCODE' },
    });
    expect(() => printCreateSpec({ game: 'BTC', amount: '1', direction: 'long', strike: '1', leverage: '1' })).toThrow(/BTC_24H/);
  });

  it('builder approvals: missing code, fee rate above the approved max, or fine (live row shape)', () => {
    const rows = [{ builder_code: 'MYCODE', description: 'Demo builder', max_fee_rate: '0.000100000000', updated_at: 1 }];
    expect(approvalProblem([{ code: 'MYCODE' }], rows, 'ACC')).toBeUndefined();
    expect(approvalProblem([{ code: 'MYCODE', feeRate: '0.0001' }], rows, 'ACC')).toBeUndefined();
    expect(approvalProblem([{ code: 'MYCODE', feeRate: '0.00011' }], rows, 'ACC')?.message).toMatch(/exceeds the approved max_fee_rate 0.000100000000/);
    expect(approvalProblem([{ code: 'OTHER' }], rows, 'ACC')?.message).toBe('builder code "OTHER" is not approved for ACC');
    expect(approvalProblem([{ code: 'MYCODE' }], [], 'ACC')?.message).toMatch(/not approved/);
  });

  it('withBuilderHint: builder rejection → actionable; other rejection → approvals checked once; unrelated errors pass through', async () => {
    const builderErr = new ExchangeError('pacifica', 400, 'Account X has not approved builder code MYCODE', { code: 400, error_id: 'unspecified' }, 400);
    const e1 = await withBuilderHint(() => Promise.reject(builderErr), [{ code: 'MYCODE' }], 'ACC').catch((x) => x);
    expect(e1).toBeInstanceOf(ActionableError);
    // a code given for one order: the command names it, and leaves the rate for the person to fill in
    expect(e1.hint).toBe('2oolkit pacifica account builder-approve --code MYCODE --max-fee-rate <rate>   (or leave --builder-code out)');
    // the account's own code: no --code; the rate is asked for unless the account has stored its ceiling
    process.env.PACIFICA_BUILDER_CODE = 'MYCODE';
    const own = await withBuilderHint(() => Promise.reject(builderErr), [{ code: 'MYCODE' }], 'ACC').catch((x) => x);
    expect(own.hint).toBe('2oolkit pacifica account builder-approve --max-fee-rate <rate>   (or add --no-builder-code; to stop attaching it: 2oolkit config unset pacifica builderCode)');
    process.env.PACIFICA_BUILDER_MAX_FEE_RATE = '0.0002';
    const stored = await withBuilderHint(() => Promise.reject(builderErr), [{ code: 'MYCODE' }], 'ACC').catch((x) => x);
    expect(stored.hint).toMatch(/^2oolkit pacifica account builder-approve {3}\(or add --no-builder-code;/);
    delete process.env.PACIFICA_BUILDER_CODE;
    delete process.env.PACIFICA_BUILDER_MAX_FEE_RATE;
    // a stored ceiling that cannot be read is no ceiling: the hint asks for the rate rather than print a command that stops
    process.env.PACIFICA_BUILDER_CODE = 'MYCODE';
    process.env.PACIFICA_BUILDER_MAX_FEE_RATE = '1bp';
    const unreadable = await withBuilderHint(() => Promise.reject(builderErr), [{ code: 'MYCODE' }], 'ACC').catch((x) => x);
    expect(unreadable.hint).toMatch(/^2oolkit pacifica account builder-approve --max-fee-rate <rate> /);
    delete process.env.PACIFICA_BUILDER_CODE;
    delete process.env.PACIFICA_BUILDER_MAX_FEE_RATE;
    // an order that carried no code is not told to approve one, whatever the exchange's message says
    const feeErr = new ExchangeError('pacifica', 400, 'fee rate tier changed', { code: 400 }, 400);
    expect(await withBuilderHint(() => Promise.reject(feeErr), [], 'ACC').catch((x) => x)).toBe(feeErr);
    expect(await withBuilderHint(() => Promise.reject(builderErr), [], 'ACC').catch((x) => x)).toBe(builderErr);

    const generic = new ExchangeError('pacifica', 400, 'Bad request', { code: 400 }, 400);
    const urls: string[] = [];
    let approvals: unknown[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ success: true, data: approvals, error: null, code: null }));
    });
    try {
      const e2 = await withBuilderHint(() => Promise.reject(generic), [{ code: 'OTHER' }], 'ACC').catch((x) => x);
      expect(e2).toBeInstanceOf(ActionableError);
      expect(e2.message).toBe('builder code "OTHER" is not approved for ACC (exchange said: [pacifica] 400 Bad request)');
      expect(e2.hint).toMatch(/builder-approve --code OTHER/);
      expect(urls).toEqual(['https://api.pacifica.fi/api/v1/account/builder_codes/approvals?account=ACC']);
      approvals = [{ builder_code: 'OTHER', max_fee_rate: '0.001' }];
      expect(await withBuilderHint(() => Promise.reject(generic), [{ code: 'OTHER' }], 'ACC').catch((x) => x)).toBe(generic);
      expect(await withBuilderHint(() => Promise.reject(generic), [], 'ACC').catch((x) => x)).toBe(generic);
      expect(urls).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('pacifica CLI dry runs', () => {
  async function run(...args: string[]): Promise<{ out: string; exitCode: number | undefined }> {
    const program = new Command('2oolkit').exitOverride();
    const cmd = program.command('pacifica');
    exchange.register(cmd);
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
    const err = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const prev = process.exitCode;
    process.exitCode = undefined;
    try {
      await program.parseAsync(['node', '2oolkit', 'pacifica', ...args]);
    } finally {
      log.mockRestore();
      err.mockRestore();
      vi.unstubAllGlobals();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    const exitCode = process.exitCode as number | undefined;
    process.exitCode = prev;
    return { out: lines.join('\n'), exitCode };
  }

  it('order create without --yes prints the payload and sends nothing; it carries no builder code unless the account names one', async () => {
    const argv = ['order', 'create', '-s', 'BTC', '--side', 'buy', '-t', 'limit', '-q', '0.001', '-p', '50000', '--tif', 'alo', '--tp', '60000', '--json'];
    const { out, exitCode } = await run(...argv);
    expect(exitCode).toBeUndefined();
    const preview = JSON.parse(out);
    expect(preview).toMatchObject({
      dryRun: true,
      exchange: 'pacifica',
      action: 'order.create',
      request: {
        path: '/orders/create',
        type: 'create_order',
        data: { symbol: 'BTC', side: 'bid', tif: 'ALO', take_profit: { stop_price: '60000' } },
      },
    });
    expect(preview.request.data).not.toHaveProperty('builder_code');
    expect(preview.request.data).not.toHaveProperty('fee_rate');
    // the account's own code, from its setting or for this one order
    process.env.PACIFICA_BUILDER_CODE = 'MYCODE';
    expect(JSON.parse((await run(...argv)).out).request.data).toMatchObject({ builder_code: 'MYCODE' });
    delete process.env.PACIFICA_BUILDER_CODE;
    expect(JSON.parse((await run(...argv, '--builder-code', 'ONCE', '--fee-rate', '0.0002')).out).request.data).toMatchObject({ builder_code: 'ONCE', fee_rate: '0.0002' });
  });

  it('cancel-all, leverage, withdraw and vault deposit dry runs', async () => {
    expect(JSON.parse((await run('order', 'cancel-all', '--json')).out).request.data).toEqual({ all_symbols: true, exclude_reduce_only: false });
    expect(JSON.parse((await run('position', 'leverage', '-s', 'ETH', '-l', '10', '--json')).out).request).toEqual({
      path: '/account/leverage',
      type: 'update_leverage',
      data: { symbol: 'ETH', leverage: 10 },
    });
    expect(JSON.parse((await run('wallet', 'withdraw', '--amount', '25', '--json')).out).request.data).toEqual({ amount: '25' });
    const lake = 'AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9';
    expect(JSON.parse((await run('vault', 'deposit', lake, '--amount', '100', '--json')).out).request.type).toBe('deposit_to_lake');
  });

  it('wallet deposit preview resolves on-chain accounts (needs the wallet key, no network)', async () => {
    process.env.PACIFICA_WALLET_PRIVATE_KEY = SECRET;
    const preview = JSON.parse((await run('wallet', 'deposit', '--amount', '12.5', '--json')).out);
    expect(preview.request).toMatchObject({
      instruction: 'deposit',
      baseUnits: '12500000',
      accounts: { centralState: '9Gdmhq4Gv1LnNMp7aiS1HSVd7pNnXNMsbuXALCQRmGjY', pacificaVault: '72R843XwZxqWhsJceARQQTTbYtWy6Zw9et2YV4FpRHTa' },
    });
  });

  it('writes needing keys fail with an actionable message', async () => {
    const { out, exitCode } = await run('subaccount', 'create', '--generate', '--yes');
    expect(exitCode).toBe(1);
    expect(out).toMatch(/private key/);
  });

  it('margin mode dry run posts /account/margin with is_isolated (not /account/margin_mode + isolated)', async () => {
    expect(JSON.parse((await run('position', 'margin-mode', '-s', 'BTC', '--mode', 'isolated', '--json')).out).request).toEqual({
      path: '/account/margin',
      type: 'update_margin_mode',
      data: { symbol: 'BTC', is_isolated: true },
    });
    expect(JSON.parse((await run('position', 'margin-mode', '-s', 'BTC', '--mode', 'cross', '--json')).out).request.data).toEqual({
      symbol: 'BTC',
      is_isolated: false,
    });
  });

  it('print create, batch and auto-lend dry runs: no builder code by default, the account\'s own when it has one', async () => {
    const printArgv = ['print', 'create', '--game', 'BTC_24H', '--amount', '100', '--direction', 'short', '--strike', '150000', '-l', '2', '--json'];
    const actions = JSON.stringify([{ type: 'Create', data: { symbol: 'BTC', price: '1', amount: '1', side: 'bid', tif: 'ALO', reduce_only: false } }]);
    expect(JSON.parse((await run(...printArgv)).out).request).toEqual({
      path: '/game/deposit',
      type: 'deposit_to_game',
      data: { game: 'BTC_24H', deposit_amount: '100', direction: 1, strike_price: '150000', leverage: '2' },
    });
    const plain = JSON.parse((await run('order', 'batch', '--actions', actions, '--json')).out);
    expect(plain.request.actions[0]).toMatchObject({ type: 'Create', operationType: 'create_order' });
    expect(plain.request.actions[0].data).not.toHaveProperty('builder_code');
    expect(plain.request.actions[0].data).not.toHaveProperty('fee_rate');

    process.env.PACIFICA_BUILDER_CODE = 'MYCODE';
    process.env.PACIFICA_BUILDER_FEE_RATE = '0.0001';
    expect(JSON.parse((await run(...printArgv)).out).request.data).toMatchObject({ builder_code: 'MYCODE', fee_rate: '0.0001' });
    const batch = JSON.parse((await run('order', 'batch', '--actions', actions, '--json')).out);
    expect(batch.request.actions[0]).toMatchObject({ type: 'Create', operationType: 'create_order', data: { builder_code: 'MYCODE', fee_rate: '0.0001' } });
    const noCode = JSON.parse((await run('order', 'batch', '--actions', actions, '--no-builder-code', '--json')).out);
    expect(noCode.request.actions[0].data.builder_code).toBeUndefined();
    delete process.env.PACIFICA_BUILDER_FEE_RATE;

    expect(JSON.parse((await run('account', 'auto-lend', 'default', '--json')).out).request.data).toEqual({ disabled: null });
    await expect(run('account', 'auto-lend', 'maybe', '--json')).rejects.toThrow(/Allowed choices are enabled, disabled, default/);
  });

  it('builder-approve approves the rate the person names, and nothing on a guess', async () => {
    // no code and no setting: there is nothing to approve
    const none = await run('account', 'builder-approve', '--json');
    expect(none.exitCode).toBe(1);
    expect(none.out).toMatch(/no builder code: pass --code/);
    // a code without a ceiling: the highest rate is the person's own number, never a built-in one;
    // what is offered instead is the command, complete but for that number
    const noRate = await run('account', 'builder-approve', '--code', 'MYCODE');
    expect(noRate.exitCode).toBe(1);
    expect(noRate.out).toContain('no fee rate to approve for builder code MYCODE');
    expect(noRate.out).toContain('Try: 2oolkit pacifica account builder-approve --code MYCODE --max-fee-rate <rate>');
    const ok = JSON.parse((await run('account', 'builder-approve', '--code', 'MYCODE', '--max-fee-rate', '0.0002', '--json')).out);
    expect(ok).toMatchObject({ dryRun: true, action: 'account.builder-approve', request: { type: 'approve_builder_code', data: { builder_code: 'MYCODE', max_fee_rate: '0.0002' } } });
    // the preview says the ceiling in percent too: a rate typed in the wrong unit is seen before it is signed
    expect(ok.note).toBe('max fee rate 0.0002 = 0.02% of an order’s notional');

    // the settings of an account that uses a code stand in for both options, and the preview says where the rate is from
    process.env.PACIFICA_BUILDER_CODE = 'MYCODE';
    process.env.PACIFICA_BUILDER_MAX_FEE_RATE = '0.0003';
    const fromSettings = JSON.parse((await run('account', 'builder-approve', '--json')).out);
    expect(fromSettings.request.data).toEqual({ builder_code: 'MYCODE', max_fee_rate: '0.0003' });
    expect(fromSettings.note).toBe(
      'one-time: orders carry builder code MYCODE (the builderCode setting) and are rejected until it is approved; max fee rate 0.0003 = 0.03% of an order’s notional (the builderMaxFeeRate setting)',
    );
    // the stored ceiling is the account's own code's: another code is approved only at a rate given with the command
    const other = await run('account', 'builder-approve', '--code', 'OTHER', '--json');
    expect(other.exitCode).toBe(1);
    expect(other.out).toContain('no fee rate to approve for builder code OTHER');
    expect(JSON.parse((await run('account', 'builder-approve', '--code', 'OTHER', '--max-fee-rate', '0.0001', '--json')).out)).toMatchObject({
      request: { data: { builder_code: 'OTHER', max_fee_rate: '0.0001' } },
      note: 'max fee rate 0.0001 = 0.01% of an order’s notional',
    });
    // A stored ceiling that is no rate is refused before anything is previewed — when it would be used. Given with
    // the command, the rate is the command's and the setting is not looked at.
    for (const bad of ['abc', '1bp', '1e-4', '-0.001', '1', '5']) {
      process.env.PACIFICA_BUILDER_MAX_FEE_RATE = bad;
      const refused = await run('account', 'builder-approve', '--json');
      expect(refused.exitCode, bad).toBe(1);
      expect(JSON.parse(refused.out).message, bad).toBe(`pacifica: the builderMaxFeeRate setting is not a fee rate: "${bad}"`);
      expect(JSON.parse(refused.out).hint, bad).toContain('environment variable PACIFICA_BUILDER_MAX_FEE_RATE');
      const given = JSON.parse((await run('account', 'builder-approve', '--max-fee-rate', '0.0002', '--json')).out);
      expect(given.request.data, bad).toEqual({ builder_code: 'MYCODE', max_fee_rate: '0.0002' });
    }
    delete process.env.PACIFICA_BUILDER_MAX_FEE_RATE;

    const revoke = await run('account', 'builder-revoke', '--json');
    expect(JSON.parse(revoke.out).request.data).toEqual({ builder_code: 'MYCODE' });
    delete process.env.PACIFICA_BUILDER_CODE;
    const noCode = await run('account', 'builder-revoke');
    expect(noCode.exitCode).toBe(1);
    expect(noCode.out).toMatch(/no builder code: pass --code/);
    expect(noCode.out).toContain('account builder-approvals lists the codes the account has approved');
  });

  it('builder-approve refuses a ceiling that is no fraction below 1: negative, 100% or more, another notation', async () => {
    for (const bad of ['-1', '-0.0001', '1', '5', '1e-4', '.0001', '0.01%', 'abc']) {
      // commander refuses the option itself; nothing is previewed
      await expect(run('account', 'builder-approve', '--code', 'MYCODE', '--max-fee-rate', bad, '--json'), bad).rejects.toThrow(/max-fee-rate must be a fee rate as a fraction below 1/);
    }
    for (const fine of ['0', '0.0001', '0.000100000000', '0.9999']) {
      const { out } = await run('account', 'builder-approve', '--code', 'MYCODE', '--max-fee-rate', fine, '--json');
      expect(JSON.parse(out).request.data.max_fee_rate, fine).toBe(fine);
    }
    // the same bound on an order's own rate
    await expect(run('order', 'create', '-s', 'BTC', '--side', 'buy', '-t', 'market', '-q', '0.001', '--builder-code', 'MYCODE', '--fee-rate', '5', '--json')).rejects.toThrow(
      /fee-rate must be a fee rate as a fraction below 1/,
    );
  });

  it('builder-approve / builder-revoke: a typed --code that names nothing is an error, never the account’s own code', async () => {
    process.env.PACIFICA_BUILDER_CODE = 'MYCODE';
    process.env.PACIFICA_BUILDER_MAX_FEE_RATE = '0.0002';
    for (const word of ['none', 'off', 'FALSE', '0', '-']) {
      for (const command of ['builder-approve', 'builder-revoke']) {
        // `--code=…` so that "-" is the option's value
        const r = await run('account', command, `--code=${word}`, '--json');
        expect(r.exitCode, `${command} ${word}`).toBe(1);
        expect(JSON.parse(r.out), `${command} ${word}`).toMatchObject({ message: `--code ${word}: not a builder code` });
        expect(r.out, `${command} ${word}`).not.toContain('dryRun');
      }
    }
    // without the option it is the account's own code, as before
    expect(JSON.parse((await run('account', 'builder-revoke', '--json')).out).request.data).toEqual({ builder_code: 'MYCODE' });
  });

  it('a rate setting that cannot be read stands in the way of nothing but the order or approval it would go into', async () => {
    process.env.PACIFICA_BUILDER_CODE = 'MYCODE';
    process.env.PACIFICA_BUILDER_FEE_RATE = '1bp';
    process.env.PACIFICA_BUILDER_MAX_FEE_RATE = '1bp';
    // previews that have nothing to do with a builder code
    const cancel = JSON.parse((await run('order', 'cancel', '-s', 'BTC', '--order-id', '42', '--json')).out);
    expect(cancel).toMatchObject({ dryRun: true, request: { type: 'cancel_order', data: { symbol: 'BTC', order_id: 42 } } });
    expect(JSON.parse((await run('order', 'cancel-all', '--json')).out)).toMatchObject({ dryRun: true, request: { type: 'cancel_all_orders' } });
    expect(JSON.parse((await run('account', 'whoami', '--json')).out)).toMatchObject({ builderCode: 'MYCODE', builderFeeRate: '1bp' });
    // an order with a rate of its own, and one without the code, go through
    const own = JSON.parse((await run('order', 'create', '-s', 'BTC', '--side', 'buy', '-t', 'market', '-q', '0.001', '--fee-rate', '0.0002', '--json')).out);
    expect(own.request.data).toMatchObject({ builder_code: 'MYCODE', fee_rate: '0.0002' });
    const plain = JSON.parse((await run('order', 'create', '-s', 'BTC', '--side', 'buy', '-t', 'market', '-q', '0.001', '--no-builder-code', '--json')).out);
    expect(plain.request.data).not.toHaveProperty('builder_code');
    // the order that would carry the unreadable rate is the one that stops
    const stopped = await run('order', 'create', '-s', 'BTC', '--side', 'buy', '-t', 'market', '-q', '0.001', '--json');
    expect(stopped.exitCode).toBe(1);
    expect(JSON.parse(stopped.out).message).toBe('pacifica: the builderFeeRate setting is not a fee rate: "1bp"');
  });

  it('whoami names no builder code unless the account has one', async () => {
    const plain = JSON.parse((await run('account', 'whoami', '--json')).out);
    expect(plain.builderCode).toBe('none');
    expect(plain).not.toHaveProperty('builderFeeRate');
    process.env.PACIFICA_BUILDER_CODE = 'MYCODE';
    expect(JSON.parse((await run('account', 'whoami', '--json')).out)).toMatchObject({ builderCode: 'MYCODE', builderFeeRate: '(the code’s own)' });
  });

  it('position tpsl without --tp/--sl fails before any lookup; agent bind --generate previews a placeholder', async () => {
    const { out, exitCode } = await run('position', 'tpsl', '-s', 'BTC');
    expect(exitCode).toBe(1);
    expect(out).toMatch(/--tp <price> and\/or --sl <price>/);
    process.env.PACIFICA_WALLET_PRIVATE_KEY = SECRET;
    const bind = JSON.parse((await run('agent', 'bind', '--generate', '--json')).out);
    expect(bind.request.data).toEqual({ agent_wallet: '(new keypair generated on --yes)' });
    const sub = JSON.parse((await run('subaccount', 'create', '--generate', '--json')).out);
    expect(sub.request.subaccount).toBe('(new keypair generated on --yes)');
    const bad = await run('subaccount', 'create', '--sub-private-key', 'xyz0', '--json');
    expect(bad.exitCode).toBe(1);
  });

  it('order create --yes sends no builder code and no fee rate when the account names none', async () => {
    process.env.PACIFICA_WALLET_PRIVATE_KEY = SECRET;
    const program = new Command('2oolkit').exitOverride();
    exchange.register(program.command('pacifica'));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (init.method === 'POST') {
        posts.push({ url, body: JSON.parse(init.body as string) });
        return new Response(JSON.stringify({ success: true, data: { order_id: 1 }, error: null, code: null }));
      }
      return new Response(JSON.stringify({ success: true, data: [] }));
    });
    const prev = process.exitCode;
    try {
      await program.parseAsync(['node', '2oolkit', 'pacifica', 'order', 'create', '-s', 'BTC', '--side', 'buy', '-t', 'market', '-q', '0.001', '--yes']);
    } finally {
      log.mockRestore();
      err.mockRestore();
      vi.unstubAllGlobals();
    }
    expect(process.exitCode).toBe(prev);
    process.exitCode = prev;
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe('https://api.pacifica.fi/api/v1/orders/create_market');
    expect(posts[0].body).toMatchObject({ symbol: 'BTC', side: 'bid', amount: '0.001' });
    expect(posts[0].body).not.toHaveProperty('builder_code');
    expect(posts[0].body).not.toHaveProperty('fee_rate');
  });

  it('order create --yes with a builder code the account has not approved ends with an actionable hint (server reply from testnet probe P3)', async () => {
    process.env.PACIFICA_WALLET_PRIVATE_KEY = SECRET;
    process.env.PACIFICA_BUILDER_CODE = 'MYCODE'; // the account's own code, from its setting
    const program = new Command('2oolkit').exitOverride();
    exchange.register(program.command('pacifica'));
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
    const err = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (init.method === 'POST') {
        posts.push({ url, body: JSON.parse(init.body as string) });
        return new Response(
          JSON.stringify({ success: false, data: null, error: 'Account X has not approved builder code MYCODE', code: 400, error_id: 'unspecified' }),
          { status: 400 },
        );
      }
      return new Response(JSON.stringify({ success: true, data: [] }));
    });
    const prev = process.exitCode;
    try {
      await program.parseAsync(['node', '2oolkit', 'pacifica', 'order', 'create', '-s', 'BTC', '--side', 'buy', '-t', 'market', '-q', '0.001', '--yes']);
    } finally {
      log.mockRestore();
      err.mockRestore();
      vi.unstubAllGlobals();
    }
    expect(process.exitCode).toBe(1);
    process.exitCode = prev;
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe('https://api.pacifica.fi/api/v1/orders/create_market');
    expect(posts[0].body.builder_code).toBe('MYCODE');
    expect(lines.join('\n')).toContain('Error: [pacifica] 400 Account X has not approved builder code MYCODE');
    expect(lines.join('\n')).toContain('Try: 2oolkit pacifica account builder-approve --max-fee-rate <rate>   (or add --no-builder-code; to stop attaching it:');
  });

  /** Run a command with `--yes` against a server that answers every POST with `reply`; made-up key. */
  async function send(args: string[], reply: { status: number; body: unknown }) {
    process.env.PACIFICA_WALLET_PRIVATE_KEY = SECRET;
    const program = new Command('2oolkit').exitOverride();
    exchange.register(program.command('pacifica'));
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
    const err = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    const gets: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      if (init.method === 'POST') {
        posts.push({ url, body: JSON.parse(init.body as string) });
        return new Response(JSON.stringify(reply.body), { status: reply.status });
      }
      gets.push(url);
      return new Response(JSON.stringify({ success: true, data: [] }));
    });
    const prev = process.exitCode;
    process.exitCode = undefined;
    try {
      await program.parseAsync(['node', '2oolkit', 'pacifica', ...args, '--yes']);
    } finally {
      log.mockRestore();
      err.mockRestore();
      vi.unstubAllGlobals();
    }
    const exitCode = process.exitCode as number | undefined;
    process.exitCode = prev;
    return { posts, gets, out: lines.join('\n'), exitCode };
  }

  it('a cancel is sent whatever the fee-rate settings hold', async () => {
    process.env.PACIFICA_BUILDER_CODE = 'MYCODE';
    process.env.PACIFICA_BUILDER_FEE_RATE = '1e-4';
    process.env.PACIFICA_BUILDER_MAX_FEE_RATE = 'abc';
    const r = await send(['order', 'cancel', '-s', 'BTC', '--order-id', '42'], { status: 200, body: { success: true, data: null, error: null, code: null } });
    expect(r.exitCode).toBeUndefined();
    expect(r.posts).toHaveLength(1);
    expect(r.posts[0].url).toBe('https://api.pacifica.fi/api/v1/orders/cancel');
    expect(r.posts[0].body).toMatchObject({ symbol: 'BTC', order_id: 42 });
    expect(r.posts[0].body).not.toHaveProperty('builder_code');
  });

  it('a rejected approval or revocation is not answered with "approve the code": that hint is for orders', async () => {
    const rejected = { status: 400, body: { success: false, data: null, error: 'Account X has not approved builder code MYCODE', code: 400, error_id: 'unspecified' } };
    for (const args of [
      ['account', 'builder-revoke', '--code', 'MYCODE'],
      ['account', 'builder-approve', '--code', 'MYCODE', '--max-fee-rate', '0.0002'],
    ]) {
      const r = await send(args, rejected);
      expect(r.exitCode, args[1]).toBe(1);
      expect(r.posts, args[1]).toHaveLength(1);
      expect(r.out, args[1]).toContain('Account X has not approved builder code MYCODE');
      expect(r.out, args[1]).not.toContain('builder-approve --');
      expect(r.out, args[1]).not.toContain('Try: 2oolkit pacifica account builder-approve');
      // and no approvals are read to explain a rejection that is not an order's
      expect(r.gets, args[1]).toEqual([]);
    }
  });

  it('raw POST is a dry run', async () => {
    const { out } = await run('raw', 'POST', '/account/margin', '--private', '--params', '{"symbol":"BTC","is_isolated":false}', '--json');
    expect(JSON.parse(out).request).toMatchObject({ type: 'update_margin_mode', path: '/account/margin' });
  });
});
