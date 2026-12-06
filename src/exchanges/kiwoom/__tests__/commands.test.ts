/**
 * Conformance of every named command against the TR table generated from the official guide.
 *
 * Each leaf command that names its TR (`[ka10001]` in the description) is run with minimal arguments against a
 * stubbed fetch (reads) or as a dry run (writes). The body it sends / previews must
 *   - go to the TR it names (api-id header, or the preview's apiId),
 *   - carry every field the guide marks required, and no field the guide does not list,
 *   - use only documented codes for enumerated fields (descriptions such as `0:전체, 1:코스피, 2:코스닥`).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Command } from 'commander';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildCandleRequest, buildSectorCandleRequest, buildUsCandleRequest } from '../builders';
import { checkParams, getEndpoint, type KiwoomField } from '../endpoints';
import { exchange } from '../index';
import { isTokenCall, mockFetch, TOKEN_REPLY, type FetchCall } from './helpers';

let home: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ['TOOLKIT_HOME', 'KIWOOM_APPKEY', 'KIWOOM_SECRETKEY', 'KIWOOM_ENV', 'KIWOOM_PAGE_DELAY_MS'];
beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'kiwoom-conf-'));
  process.env.TOOLKIT_HOME = home;
  process.env.KIWOOM_APPKEY = 'test-appkey-0000';
  process.env.KIWOOM_SECRETKEY = 'test-secret-0000';
  process.env.KIWOOM_PAGE_DELAY_MS = '0';
  delete process.env.KIWOOM_ENV;
});
afterAll(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a process that was just stopped may hold its folder a moment longer (Windows)
});

function program(): Command {
  const p = new Command('2oolkit').exitOverride().configureOutput({ writeOut: () => undefined, writeErr: () => undefined });
  exchange.register(p.command('kiwoom'));
  return p;
}

function leaves(cmd: Command, prefix: string[] = []): Array<{ cmd: Command; path: string[] }> {
  const out: Array<{ cmd: Command; path: string[] }> = [];
  for (const sub of cmd.commands) {
    const p = [...prefix, sub.name()];
    if (sub.commands.length) out.push(...leaves(sub, p));
    else out.push({ cmd: sub, path: p });
  }
  return out;
}

/** Positional values by argument name; US commands get a US ticker. */
function positional(name: string, us: boolean): string {
  const table: Record<string, string> = {
    symbol: us ? 'AAPL' : '005930',
    symbols: '005930,000660',
    sector: '001',
    orderId: '0000123',
    groupId: '1',
    themeCode: '100',
    groupCode: '100',
    code: '100',
    seq: '1',
  };
  return table[name] ?? '1';
}

/** Required options / options a command needs to reach its request. */
const EXTRA: Record<string, string[]> = {
  'account pnl': ['--start', '20261101'],
  'account pnl-by-stock': ['--start', '20261101'],
  'account withdrawable': ['--side', 'buy', '--price', '70000'],
  'account transactions': ['--start', '20261101'],
  'account daily-returns': ['--start', '20261101'],
  'account daily-assets': ['--start', '20261101'],
  'market short-sale': ['--start', '20261101'],
  'us orderable': ['--price', '100.5'],
  'frac fills': ['--start', '20261101'],
  'frac conversions': ['--start', '20261101'],
  'us quote': ['--exchange', 'ND'],
  'us orderbook': ['--exchange', 'ND'],
  'us trades': ['--exchange', 'ND'],
  'us daily': ['--exchange', 'ND'],
};

/** Write commands: argv that reaches the preview. */
const WRITE_ARGS: Record<string, string[]> = {
  'order buy': ['-s', '005930', '-q', '1', '-p', '70000'],
  'order sell': ['-s', '005930', '-q', '1', '-p', '70000'],
  'order modify': ['--order-id', '0000123', '-s', '005930', '-p', '70500'],
  'order cancel': ['--order-id', '0000123', '-s', '005930'],
  'gold buy': ['-q', '1', '-p', '150000'],
  'gold sell': ['-q', '1', '-p', '150000'],
  'gold modify': ['--order-id', '0000123', '-p', '150500'],
  'gold cancel': ['--order-id', '0000123'],
  'reserve buy': ['-s', '005930', '-q', '1', '-p', '70000'],
  'reserve sell': ['-s', '005930', '-q', '1', '-p', '70000', '--kind', 'period-remaining', '--start', '20261207', '--end', '20261218'],
  'reserve cancel': ['--registered', '20261207', '--seq', '3'],
  'reserve modify-price': ['--registered', '20261207', '--seq', '3', '-s', '005930', '-p', '71000'],
  'reserve modify-end': ['--registered', '20261207', '--seq', '3', '-s', '005930', '--start', '20261207', '--end', '20261220'],
  'frac buy': ['-s', '005930', '--amount', '5000'],
  'frac sell': ['-s', '005930', '-q', '0.125'],
  'frac cancel': ['-s', '005930', '--request-no', '4', '--execution-date', '20261207'],
  'us buy': ['-s', 'AAPL', '-q', '1', '--exchange', 'ND', '-p', '190.25'],
  'us sell': ['-s', 'AAPL', '-q', '1', '--exchange', 'ND', '-t', 'stop', '--trigger-price', '180'],
  'us modify': ['--order-id', '0000123', '-s', 'AAPL', '--exchange', 'ND', '-p', '191'],
  'us cancel': ['--order-id', '0000123', '-s', 'AAPL', '--exchange', 'ND'],
  'us reserve buy': ['-s', 'AAPL', '-q', '1', '--exchange', 'ND', '-p', '190'],
  'us reserve sell': ['-s', 'AAPL', '-q', '2', '--exchange', 'NY', '-t', 'moc', '--kind', 'period-fixed', '--start', '20261207', '--end', '20261211'],
  'us reserve cancel': ['--reservation-no', '26', '--date', '20261207', '-s', 'AAPL', '--exchange', 'ND'],
  'us fx-exchange': ['--direction', 'krw-usd', '--amount', '100000'],
};

/** Not TR-bound in a checkable way: WebSocket, multi-TR helpers, offline helpers, escape hatches. */
const NOT_CHECKED = /^(stream |condition |auth |spec |api$|raw$|market candles$|sector candles$|us candles$)/;

/** Documented codes of an enumerated field, when its description is a code list (`0:전체, 1:코스피`). */
export function documentedCodes(f: KiwoomField): string[] | undefined {
  const d = f.description;
  // a code list starts with a code; skip free text that merely contains a colon (단위: 원, YYYYMMDD, …)
  if (!/^\s*[%A-Za-z0-9]{1,5}\s*[:.]/.test(d)) return undefined;
  const codes = [...d.matchAll(/(?:^|[\s,(/])([%A-Za-z0-9]{1,5})\s*:/g)].map((m) => m[1]);
  // "00:지정가 03시장가 …" (ust20000/ust20001 omit one colon)
  for (const m of d.matchAll(/(?:^|\s)(\d{2})(?=[가-힣])/g)) codes.push(m[1]);
  return codes.length >= 2 ? codes : undefined;
}

interface Captured {
  apiId: string;
  body: Record<string, unknown>;
}

async function runRead(argv: string[]): Promise<Captured[]> {
  const calls: FetchCall[] = mockFetch((c) => {
    if (isTokenCall(c)) return TOKEN_REPLY();
    if (c.headers['api-id'] === 'usa10098') return { body: { return_code: 0, list: [{ stk_cd: 'AAPL', stex_tp: 'ND' }] } };
    return { body: { return_code: 0, return_msg: 'ok' } };
  });
  const errs: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const err = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void errs.push(a.join(' ')));
  const table = vi.spyOn(console, 'table').mockImplementation(() => undefined);
  try {
    await program().parseAsync(['node', '2oolkit', 'kiwoom', ...argv, '--json']);
  } finally {
    log.mockRestore();
    err.mockRestore();
    table.mockRestore();
    vi.unstubAllGlobals();
    process.exitCode = undefined;
  }
  const trs = calls.filter((c) => !isTokenCall(c)).map((c) => ({ apiId: c.headers['api-id'], body: c.body as Record<string, unknown> }));
  if (!trs.length) throw new Error(`no request for ${argv.join(' ')}: ${errs.join(' ')}`);
  return trs;
}

async function runWrite(argv: string[]): Promise<Captured> {
  const out: string[] = [];
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('network must not be used in a dry run'))));
  const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
  const err = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
  try {
    await program().parseAsync(['node', '2oolkit', 'kiwoom', ...argv, '--json']);
  } finally {
    log.mockRestore();
    err.mockRestore();
    vi.unstubAllGlobals();
    process.exitCode = undefined;
  }
  const preview = JSON.parse(out.join('\n'));
  if (!preview.dryRun) throw new Error(`no preview for ${argv.join(' ')}: ${out.join(' ')}`);
  return { apiId: preview.request.apiId, body: preview.request.body };
}

let enumChecks = 0;
function conformance(apiId: string, body: Record<string, unknown>): string[] {
  const ep = getEndpoint(apiId);
  const problems: string[] = [];
  const { missing, unknown } = checkParams(ep, body);
  if (missing.length) problems.push(`missing required ${missing.map((f) => f.name).join(', ')}`);
  if (unknown.length) problems.push(`undocumented ${unknown.join(', ')}`);
  for (const f of ep.fields) {
    const v = body[f.name];
    if (typeof v !== 'string' || v === '') continue;
    const codes = documentedCodes(f);
    if (codes) enumChecks += 1;
    if (codes && !codes.includes(v)) problems.push(`${f.name}=${v} not in documented codes ${codes.join('/')}`);
  }
  return problems;
}

describe('kiwoom named commands conform to the guide', () => {
  const all = leaves(program().commands[0]);

  it('every read command sends a documented body to the TR it names', { timeout: 60_000 }, async () => {
    const problems: string[] = [];
    let checked = 0;
    for (const { cmd, path: p } of all) {
      const key = p.join(' ');
      const desc = cmd.description();
      if (NOT_CHECKED.test(key) || desc.includes('dry run unless --yes')) continue;
      const id = /\[([a-z]{2,3}\d{5})/.exec(desc)?.[1];
      if (!id) continue;
      const us = p[0] === 'us';
      const args = (cmd.registeredArguments ?? []).filter((a) => a.required).map((a) => positional(a.name(), us));
      const trs = await runRead([...p, ...args, ...(EXTRA[key] ?? [])]).catch((e: Error) => {
        problems.push(`${key}: ${e.message}`);
        return [];
      });
      const tr = trs.find((t) => t.apiId === id);
      if (!tr) {
        if (trs.length) problems.push(`${key}: sent ${trs.map((t) => t.apiId).join(',')} instead of ${id}`);
        continue;
      }
      checked += 1;
      for (const msg of conformance(id, tr.body)) problems.push(`${key} [${id}]: ${msg}`);
    }
    expect(problems).toEqual([]);
    if (process.env.DEBUG_CONFORMANCE) console.info(`checked ${checked} read commands, ${enumChecks} enumerated values`);
    expect(checked).toBeGreaterThanOrEqual(110);
    expect(enumChecks).toBeGreaterThanOrEqual(150);
  });

  it('every write command previews a documented body for its TR', async () => {
    const writes = all.filter(({ cmd, path: p }) => cmd.description().includes('dry run unless --yes') && !NOT_CHECKED.test(p.join(' ')));
    const problems: string[] = [];
    for (const { path: p } of writes) {
      const key = p.join(' ');
      const argv = WRITE_ARGS[key];
      if (!argv) {
        problems.push(`${key}: no args in WRITE_ARGS`);
        continue;
      }
      const { apiId, body } = await runWrite([...p, ...argv]);
      expect(getEndpoint(apiId).write, `${key} → ${apiId}`).toBe(true);
      for (const msg of conformance(apiId, body)) problems.push(`${key} [${apiId}]: ${msg}`);
    }
    expect(problems).toEqual([]);
    expect(writes.length).toBe(Object.keys(WRITE_ARGS).length);
  });

  it('candle helpers build documented bodies for every interval (stock, 정규장, sector, US)', () => {
    const problems: string[] = [];
    const check = (r: { apiId: string; params: Record<string, string>; listKey: string }) => {
      for (const msg of conformance(r.apiId, r.params)) problems.push(`${r.apiId}: ${msg}`);
      if (!getEndpoint(r.apiId).lists.includes(r.listKey)) problems.push(`${r.apiId}: list ${r.listKey} not documented`);
    };
    for (const interval of ['1t', '3t', '5t', '10t', '30t', '1m', '3m', '5m', '10m', '15m', '30m', '45m', '60m', '1d', '1w', '1M', '1y']) {
      for (const regular of [false, true]) check(buildCandleRequest({ symbol: '005930', interval, regular, adjusted: regular }));
      check(buildSectorCandleRequest({ sector: '001', interval }));
    }
    for (const interval of ['1t', '120t', '1m', '40m', '120m', '1d', '1w', '1M', '1y', '1Q']) check(buildUsCandleRequest({ symbol: 'AAPL', exchange: 'ND', interval, krw: true }));
    expect(problems).toEqual([]);
  });

  it('parses code lists the way the guide writes them', () => {
    const f = (description: string) => ({ name: 'x', label: 'x', required: false, description });
    expect(documentedCodes(f('0:전체, 1:코스피, 2:코스닥'))).toEqual(['0', '1', '2']);
    expect(documentedCodes(f('%:전체,1:매도,2:매수'))).toEqual(['%', '1', '2']);
    expect(documentedCodes(f('00:지정가 03시장가 26:VWAP지정가 27:TWAP지정가'))).toEqual(['00', '26', '27', '03']);
    expect(documentedCodes(f('YYYYMMDD'))).toBeUndefined();
    expect(documentedCodes(f('단위: 원'))).toBeUndefined();
  });
});
