import { describe, expect, it } from 'vitest';
import { buildArgv, InputError } from '../argv';
import { demoCatalog } from './fixture';

const catalog = demoCatalog();
const place = catalog.find('demo', 'order place')!;
const ticker = catalog.find('demo', 'market ticker')!;
const candles = catalog.find('demo', 'market candles')!;

describe('MCP argv building', () => {
  it('puts the profile after the exchange, values as --name=value, --json always, positionals after --', () => {
    expect(buildArgv(ticker, { positional: ['KRW-BTC'], options: { limit: 5 }, profile: 'corp' }, false)).toEqual(['demo', '--profile=corp', 'market', 'ticker', '--limit=5', '--json', '--', 'KRW-BTC']);
    expect(buildArgv(ticker, { positional: ['-1'] }, false)).toEqual(['demo', 'market', 'ticker', '--json', '--', '-1']); // cannot be read as a flag
    expect(buildArgv(candles, { positional: ['A', 'B', 'C'] }, false).slice(-4)).toEqual(['--', 'A', 'B', 'C']); // variadic
  });

  it('maps switches, negated switches, lists and optional values', () => {
    const argv = buildArgv(place, { options: { symbol: 'BTC-USDT', reduceOnly: true, check: false, tag: ['a', 'b'], tp: true, qty: '-0.5', side: null } }, false);
    expect(argv).toEqual(['demo', 'order', 'place', '--symbol=BTC-USDT', '--reduce-only', '--no-check', '--tag=a', '--tag=b', '--tp', '--qty=-0.5', '--json']);
    expect(buildArgv(place, { options: { 'reduce-only': false, 'no-check': true, tp: '61000', tag: [] } }, false)).toEqual(['demo', 'order', 'place', '--no-check', '--tp=61000', '--json']);
  });

  it('adds --yes only when executing, and never lets the input add it', () => {
    expect(buildArgv(place, { options: { symbol: 'X' } }, false)).not.toContain('--yes');
    expect(buildArgv(place, { options: { symbol: 'X' } }, true).slice(-2)).toEqual(['--json', '--yes']);
    for (const key of ['yes', 'y', 'json', 'output', 'o', 'profile', 'P', 'help']) {
      expect(() => buildArgv(place, { options: { [key]: true } }, false), key).toThrow(/set by the server/);
    }
    // A value is always bound to its own flag, so it cannot smuggle another flag in.
    expect(buildArgv(place, { options: { symbol: '--yes' } }, false)).toEqual(['demo', 'order', 'place', '--symbol=--yes', '--json']);
    expect(buildArgv(ticker, { positional: ['--yes'] }, false)).toEqual(['demo', 'market', 'ticker', '--json', '--', '--yes']);
  });

  it('refuses borrowing asked for inside a value that is the request as JSON', () => {
    // field names of real exchanges (made-up values): a batch of orders, extra request fields, raw parameters
    for (const json of [
      '[{"symbol":"SOL_USDC","side":"Bid","quantity":"1000","autoBorrow":true}]',
      '{"sideEffectType":"MARGIN_BUY"}',
      '{"isLeverage":1}',
      '{"orders":[{"x":{"autoLendRedeem":true}}]}',
      '{"mode":"AUTO_BORROW_REPAY"}',
    ]) {
      expect(() => buildArgv(place, { options: { symbol: json } }, false), json).toThrow(/asks for borrowing or lending, which is not offered through an AI tool/);
      expect(() => buildArgv(place, { options: { tag: [json] } }, false), json).toThrow(/borrowing or lending/);
    }
    // JSON without it, and text that is not JSON, go through as they are
    expect(buildArgv(place, { options: { symbol: '{"symbol":"BTC-USDT","marginMode":"cross"}' } }, false)).toContain('--symbol={"symbol":"BTC-USDT","marginMode":"cross"}');
    expect(buildArgv(place, { options: { symbol: '[borrow' } }, false)).toContain('--symbol=[borrow');
  });

  it('rejects unknown options, wrong value kinds, extra positionals and bad profile names', () => {
    expect(() => buildArgv(place, { options: { nope: 1 } }, false)).toThrow(/has no option "nope"\. Options: symbol, side, qty, reduce-only, no-check, tag, tp/);
    expect(() => buildArgv(place, { options: { 'reduce-only': 'yes' } }, false)).toThrow(/is a switch/);
    expect(() => buildArgv(place, { options: { symbol: { a: 1 } } }, false)).toThrow(/must be a string or number/);
    expect(() => buildArgv(place, { options: ['--yes'] }, false)).toThrow(/options must be an object/);
    expect(() => buildArgv(ticker, { positional: ['a', 'b'] }, false)).toThrow(/takes 1 positional argument\(s\) \(symbol\), got 2/);
    expect(() => buildArgv(ticker, { positional: 'KRW-BTC' }, false)).toThrow(/positional must be an array/);
    for (const profile of ['../x', 'Corp', '--yes', 'a b', 5]) expect(() => buildArgv(ticker, { profile }, false), String(profile)).toThrow(InputError);
  });
});
