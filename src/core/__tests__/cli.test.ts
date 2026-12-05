import { Command, InvalidArgumentError } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  action,
  confirmWrite,
  oneOf,
  parseDecimal,
  parseInteger,
  parseJson,
  parseList,
  parseNumber,
  parseTime,
  readCommand,
  writeCommand,
} from '../cli';
import { ActionableError, ExchangeError, handleError, serializeError } from '../errors';
import { HttpError } from '../http';
import { isJson, output, toJson } from '../output';

let logs: string[];
let errs: string[];
beforeEach(() => {
  logs = [];
  errs = [];
  vi.spyOn(console, 'log').mockImplementation((...a) => void logs.push(a.map(String).join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a) => void errs.push(a.map(String).join(' ')));
  vi.spyOn(console, 'table').mockImplementation((rows) => void logs.push(`TABLE ${JSON.stringify(rows)}`));
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
});

describe('parsers', () => {
  it('parseDecimal keeps the string and rejects non-decimals', () => {
    expect(parseDecimal('0.00012300')).toBe('0.00012300');
    expect(parseDecimal(' 42 ')).toBe('42');
    expect(parseDecimal('-1.5')).toBe('-1.5');
    for (const bad of ['', '1e5', '.5', '5.', '1,000', 'abc', '0x10', 'NaN', 'Infinity']) {
      expect(() => parseDecimal(bad, 'qty')).toThrow(InvalidArgumentError);
    }
  });

  it('parseNumber / parseInteger', () => {
    expect(parseNumber('1.5')).toBe(1.5);
    expect(() => parseNumber('')).toThrow(/must be a number/);
    expect(() => parseNumber('abc')).toThrow();
    expect(parseInteger('10')).toBe(10);
    expect(() => parseInteger('1.5', 'limit')).toThrow('limit must be an integer, got "1.5"');
  });

  it('parseTime accepts epoch ms, epoch s and dates', () => {
    expect(parseTime('1764547200000')).toBe(1764547200000);
    expect(parseTime('1764547200')).toBe(1764547200000);
    expect(parseTime('2025-12-01T00:00:00Z')).toBe(1764547200000);
    expect(() => parseTime('yesterday-ish')).toThrow(InvalidArgumentError);
  });

  it('oneOf / parseList / parseJson', () => {
    expect(oneOf(['buy', 'sell'] as const, 'side')('buy')).toBe('buy');
    expect(() => oneOf(['buy', 'sell'] as const, 'side')('BUY')).toThrow('side must be one of: buy, sell');
    expect(parseList(' a, b ,,c ')).toEqual(['a', 'b', 'c']);
    expect(parseJson('{"a":[1]}')).toEqual({ a: [1] });
    expect(() => parseJson('{a:1}', '--params')).toThrow('--params must be valid JSON');
  });
});

describe('command builders', () => {
  it('readCommand adds output flags; writeCommand adds --yes and the dry-run note', () => {
    const root = new Command('x');
    const r = readCommand(root, 'ticker <symbol>', 'Ticker');
    const w = writeCommand(root, 'create', 'Place an order');
    expect(r.options.map((o) => o.long)).toEqual(['--output', '--json']);
    expect(w.options.map((o) => o.long)).toEqual(['--output', '--json', '--yes']);
    expect(w.description()).toBe('Place an order (dry run unless --yes)');
  });
});

describe('confirmWrite', () => {
  const preview = { exchange: 'ex', action: 'order.create', request: { symbol: 'BTC', auth: { password: 'p', otp: '1' } }, redact: ['password'] };

  it('returns true with --yes and prints nothing', () => {
    expect(confirmWrite({ yes: true }, preview)).toBe(true);
    expect(logs).toEqual([]);
  });

  it('prints a JSON dry run with nested secrets redacted, leaving the request untouched', () => {
    expect(confirmWrite({ json: true }, preview)).toBe(false);
    const printed = JSON.parse(logs.join('\n'));
    expect(printed).toEqual({ dryRun: true, exchange: 'ex', action: 'order.create', request: { symbol: 'BTC', auth: { password: '***', otp: '1' } }, hint: 'add --yes to send' });
    expect(preview.request.auth.password).toBe('p');
  });

  it('prints a readable dry run by default', () => {
    expect(confirmWrite({}, { exchange: 'ex', action: 'wallet.withdraw', request: { amount: '1' }, note: 'fee 0.1' })).toBe(false);
    expect(logs[0]).toContain('DRY RUN — nothing was sent');
    expect(logs.join('\n')).toMatch(/note\s+fee 0\.1/);
  });
});

describe('action()', () => {
  it('prints the handler result as JSON with --json', async () => {
    await action(async () => ({ big: 2n ** 64n }))({ json: true }, {});
    expect(JSON.parse(logs[0])).toEqual({ big: '18446744073709551616' });
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('turns thrown errors into exit code 1 with a hint', async () => {
    await action(async () => {
      throw new ActionableError('missing key', '2oolkit config set ex apiKey');
    })({}, {});
    expect(process.exitCode).toBe(1);
    expect(errs).toEqual(['Error: missing key', 'Try: 2oolkit config set ex apiKey']);
  });
});

describe('handleError / serializeError', () => {
  it('suggests checking credentials on auth failures', () => {
    handleError(new HttpError(401, 'GET', 'https://x/api?sig=secret', { msg: 'bad key' }));
    expect(errs[0]).toBe('Error: HTTP 401 GET https://x/api: {"msg":"bad key"}');
    expect(errs[1]).toContain('2oolkit config list');
    errs.length = 0;
    handleError(new ExchangeError('okx', 50113, 'Invalid Sign'));
    expect(errs[1]).toContain('2oolkit config list');
  });

  it('reports Retry-After on 429', () => {
    handleError(new HttpError(429, 'GET', 'https://x', 'slow down', new Headers({ 'retry-after': '7' })));
    expect(errs).toContain('Rate limited — retry after 7s');
  });

  it('JSON mode prints a structured error to stderr', () => {
    handleError(new ExchangeError('bybit', 10001, 'params error', { retCode: 10001 }, 200), { json: true });
    expect(JSON.parse(errs[0])).toEqual({ error: 'ExchangeError', exchange: 'bybit', code: 10001, status: 200, message: '[bybit] 10001 params error', data: { retCode: 10001 } });
    expect(serializeError('x')).toEqual({ error: 'Unknown', message: 'x' });
    expect(serializeError(new ActionableError('m', 'h'))).toEqual({ error: 'ActionableError', message: 'm', hint: 'h' });
  });

  it('HttpError strips the query string (signatures) from its message and truncates long bodies', () => {
    const e = new HttpError(500, 'POST', 'https://x/y?signature=abc', 'z'.repeat(600));
    expect(e.message).not.toContain('signature');
    expect(e.message.length).toBeLessThan(560);
  });
});

describe('output', () => {
  it('isJson / toJson', () => {
    expect(isJson({ json: true })).toBe(true);
    expect(isJson({ output: 'json' })).toBe(true);
    expect(isJson({ output: 'table' })).toBe(false);
    expect(isJson(undefined)).toBe(false);
    expect(toJson({ n: 1n })).toBe('{\n  "n": "1"\n}');
  });

  it('tables arrays of objects with nested values inlined, prints objects as key/value lines', () => {
    output([{ a: 1, b: { c: 2 } }]);
    expect(logs[0]).toBe('TABLE [{"a":1,"b":"{\\"c\\":2}"}]');
    logs.length = 0;
    output({ symbol: 'BTC', last: '1' });
    expect(logs).toEqual(['symbol  BTC', 'last    1']);
    logs.length = 0;
    output([]);
    output(null);
    output({});
    expect(logs).toEqual(['(no rows)', '(empty)', '(empty)']);
  });
});

describe('auth hint matches real exchange messages', () => {
  const auth = [
    ['okx', 50113, 'Invalid Sign'],
    ['bybit', 10004, 'error sign! origin_string[...]'],
    ['bybit', 10003, 'API key is invalid.'],
    ['binance', -1022, 'Signature for this request is not valid.'],
    ['binance', -2015, 'Invalid API-key, IP, or permissions for action.'],
    ['upbit', 'jwt_verification', 'Failed to verify Jwt token.'],
    ['upbit', 'invalid_access_key', 'Invalid access key.'],
    ['okx', 50105, 'Invalid OK-ACCESS-PASSPHRASE'],
    ['flipster', 401, 'Unauthorized'],
  ] as const;
  const notAuth = [
    ['okx', 51008, 'Order failed. Insufficient USDT balance in account.'],
    ['bybit', 10001, 'params error: symbol invalid'],
    ['binance', -1013, 'Filter failure: LOT_SIZE'],
  ] as const;
  it.each(auth)('%s %s %s → hint', (ex, code, msg) => {
    handleError(new ExchangeError(ex, code, msg));
    expect(errs.some((e) => e.includes('2oolkit config list'))).toBe(true);
  });
  it.each(notAuth)('%s %s %s → no hint', (ex, code, msg) => {
    handleError(new ExchangeError(ex, code, msg));
    expect(errs.some((e) => e.includes('2oolkit config list'))).toBe(false);
  });
});

describe('status hints for any error shape', () => {
  class VenueError extends Error {
    constructor(
      public status: number,
      public retryAfter?: number,
    ) {
      super(`venue ${status}`);
    }
  }
  it('429 from a custom error with retryAfter, and without', () => {
    handleError(new VenueError(429, 3));
    expect(errs).toContain('Rate limited — retry after 3s');
    errs.length = 0;
    handleError(new ExchangeError('toss', 'rate-limit', 'too many', undefined, 429));
    expect(errs).toContain('Rate limited — slow down and retry later');
    expect(errs.some((e) => e.includes('config list'))).toBe(false);
  });
  it('403 mentions permissions and IP allowlist', () => {
    handleError(new VenueError(403));
    expect(errs[1]).toContain('IP allowlist');
  });
});
