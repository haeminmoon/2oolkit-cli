import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setMissingKeysHandler } from '../core/cli';
import type { MissingCredentialsError } from '../core/errors';
import { EXCHANGES } from '../exchanges/registry';
import { buildProgram } from '../index';

/**
 * "When a command needs keys that are not registered yet, 2oolkit asks whether to open the page" — for every
 * exchange, also those whose requirement is "one of two keys" or whose client finds out only when it signs. One
 * account read per exchange, run through the whole command tree with nothing registered and the network closed.
 */
const ACCOUNT_READ: Record<string, string[]> = {
  arcus: ['account', 'info'],
  backpack: ['account', 'info'],
  binance: ['spot', 'account', 'info'],
  bithumb: ['account', 'balances'],
  bybit: ['account', 'balance'],
  flipster: ['account', 'info'],
  grvt: ['account', 'summary'],
  hyperliquid: ['account', 'state'],
  kiwoom: ['account', 'balance'],
  lighter: ['account', 'limits'],
  okx: ['account', 'balance'],
  pacifica: ['account', 'info'],
  qfex: ['account', 'balance'],
  toss: ['account', 'list'],
  upbit: ['account', 'balances'],
  variational: ['account', 'summary'],
};

describe('keys that are missing are reported as such by every exchange', () => {
  let requests: string[];
  beforeEach(() => {
    requests = [];
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', async (input: unknown) => {
      requests.push(String(input));
      throw new Error('the network is closed in this test');
    });
  });
  afterEach(() => {
    setMissingKeysHandler(undefined);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    process.exitCode = 0;
  });

  it('has a command for every exchange', () => {
    expect(Object.keys(ACCOUNT_READ).sort()).toEqual(EXCHANGES.map((ex) => ex.id).sort());
  });

  /**
   * Commands that sign, where a module checks for a signing key on a path of its own. A preview needs no key, so the
   * two writes carry `--yes` — with no key there is nothing to sign with, and the network is closed in this file.
   */
  const SIGNING: Array<[string, string[]]> = [
    ['pacifica', ['order', 'cancel-all', '--yes']],
    ['lighter', ['order', 'cancel-all', '--yes']],
    ['binance', ['spot', 'order', 'open']],
  ];

  for (const [exchange, command] of [...Object.entries(ACCOUNT_READ), ...SIGNING]) {
    it(`${exchange} ${command.join(' ')}: the person is asked about this exchange and account, before anything is sent`, async () => {
      const asked: MissingCredentialsError[] = [];
      setMissingKeysHandler(async (missing) => (asked.push(missing), 'declined'));
      await buildProgram()
        .exitOverride()
        .parseAsync(['node', '2oolkit', exchange, ...command]);
      expect(asked).toHaveLength(1);
      expect(asked[0].exchange).toBe(exchange);
      expect(asked[0].profile).toBe('default');
      const settings = EXCHANGES.find((ex) => ex.id === exchange)!.credentials.map((spec) => spec.key);
      expect(asked[0].missing.length).toBeGreaterThan(0);
      for (const name of asked[0].missing) expect(settings, `${exchange}: "${name}" is a setting of this exchange`).toContain(name);
      expect(requests).toEqual([]);
      expect(process.exitCode).toBe(1);
    });
  }
});
