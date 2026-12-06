import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Command } from 'commander';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { exchange } from '../index';
import { isTokenCall, mockFetch, TOKEN_REPLY } from './helpers';

/**
 * CLI flag → request mapping. Every network call goes to a stubbed fetch; credentials are fake and
 * the config/token cache live in a temp TOOLKIT_HOME.
 */
let home: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ['TOOLKIT_HOME', 'KIWOOM_APPKEY', 'KIWOOM_SECRETKEY', 'KIWOOM_ENV', 'KIWOOM_PAGE_DELAY_MS'];

beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'kiwoom-test-'));
  process.env.TOOLKIT_HOME = home;
});
afterAll(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a process that was just stopped may hold its folder a moment longer (Windows)
});

let out: string[];
let err: string[];
beforeEach(() => {
  delete process.env.KIWOOM_APPKEY;
  delete process.env.KIWOOM_SECRETKEY;
  delete process.env.KIWOOM_ENV;
  process.env.KIWOOM_PAGE_DELAY_MS = '0';
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void err.push(a.join(' ')));
  vi.spyOn(console, 'table').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  process.exitCode = undefined;
});

async function run(...args: string[]): Promise<void> {
  const program = new Command('2oolkit').exitOverride().configureOutput({ writeOut: () => undefined, writeErr: (s) => void err.push(s) });
  const cmd = program.command('kiwoom');
  exchange.register(cmd);
  await program.parseAsync(['node', '2oolkit', 'kiwoom', ...args]);
}

const json = () => JSON.parse(out.join('\n'));
const fakeCreds = () => {
  process.env.KIWOOM_APPKEY = 'test-appkey-0000';
  process.env.KIWOOM_SECRETKEY = 'test-secret-0000';
};
const noNetwork = () => vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('network must not be used'))));

describe('kiwoom CLI write commands (dry run)', () => {
  it('order buy maps flags to the kt10000 body without touching the network or credentials', async () => {
    noNetwork();
    await run('order', 'buy', '-s', '005930', '-q', '3', '-p', '70000', '--tif', 'ioc', '--json');
    expect(json()).toMatchObject({
      dryRun: true,
      exchange: 'kiwoom',
      action: 'order.buy',
      request: { apiId: 'kt10000', path: '/api/dostk/ordr', body: { dmst_stex_tp: 'KRX', stk_cd: '005930', ord_qty: '3', ord_uv: '70000', trde_tp: '10', cond_uv: '' } },
    });
    expect(json().note).toContain('REAL MONEY');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('credit sell with loan date, NXT routing', async () => {
    noNetwork();
    await run('order', 'sell', '-s', '000660', '-q', '2', '-p', '200000', '--credit', '--loan-date', '20261103', '--exchange', 'NXT', '--json');
    expect(json().request).toEqual({
      apiId: 'kt10007',
      path: '/api/dostk/crdordr',
      body: { dmst_stex_tp: 'NXT', stk_cd: '000660', ord_qty: '2', ord_uv: '200000', trde_tp: '0', crd_deal_tp: '33', crd_loan_dt: '20261103', cond_uv: '' },
    });
  });

  it('modify / cancel default qty 0 (all remaining); mock env shows in the note', async () => {
    noNetwork();
    process.env.KIWOOM_ENV = 'mock';
    await run('order', 'modify', '--order-id', '0000123', '-s', '005930', '-p', '71000', '--json');
    expect(json().request.body).toEqual({ dmst_stex_tp: 'KRX', orig_ord_no: '0000123', stk_cd: '005930', mdfy_qty: '0', mdfy_uv: '71000', mdfy_cond_uv: '' });
    expect(json().note).toContain('mock');
    out = [];
    await run('order', 'cancel', '--order-id', '0000123', '-s', '005930', '--credit', '--json');
    expect(json().request).toMatchObject({ apiId: 'kt10009', body: { cncl_qty: '0' } });
  });

  it('US / gold / FX writes are gated too', async () => {
    noNetwork();
    await run('us', 'buy', '-s', 'NVDA', '-q', '1', '--exchange', 'nasdaq', '-p', '100.5', '--json');
    expect(json().request).toEqual({ apiId: 'ust20000', path: '/api/us/ordr', body: { stex_tp: 'ND', stk_cd: 'NVDA', ord_qty: '1', ord_uv: '100.5', trde_tp: '00' } });
    out = [];
    await run('gold', 'sell', '-q', '1', '-p', '150000', '--json');
    expect(json().request.body).toEqual({ stk_cd: 'M04020000', ord_qty: '1', ord_uv: '150000', trde_tp: '00' });
    out = [];
    await run('us', 'fx-exchange', '--direction', 'usd-krw', '--amount', '100', '--json');
    expect(json().request.body).toEqual({ exch_tp: '2', fc_exmn_amt: '100' });
  });

  it('generic api gates write TRs and validates fields offline', async () => {
    noNetwork();
    await run('api', 'kt10003', '--params', '{"dmst_stex_tp":"KRX","orig_ord_no":"1","stk_cd":"005930","cncl_qty":"0"}', '--json');
    expect(json()).toMatchObject({ dryRun: true, action: 'api.kt10003' });
    out = [];
    await run('api', 'ka10081', '--params', '{"stk_cd":"005930"}');
    expect(process.exitCode).toBe(1);
    expect(err.join('\n')).toMatch(/missing required field\(s\): base_dt/);
    process.exitCode = undefined;
    err = [];
    await run('api', 'ka10001', '--params', '{"stk_cd":"005930","stk_code":"005930"}');
    expect(err.join('\n')).toMatch(/undocumented field\(s\): stk_code/);
  });

  it('raw is always a dry run without --yes — even for a read TR, since every Kiwoom TR is a POST', async () => {
    noNetwork();
    await run('raw', 'POST', '/api/dostk/stkinfo', '--api-id', 'ka10001', '--params', '{"stk_cd":"005930"}', '--json');
    expect(json()).toMatchObject({ dryRun: true, request: { method: 'POST', path: '/api/dostk/stkinfo', apiId: 'ka10001' }, note: expect.stringContaining('ka10001') });
  });

  it('api is read/write aware: a read TR runs without --yes, a write TR previews', async () => {
    fakeCreds();
    const calls = mockFetch((c) => (isTokenCall(c) ? TOKEN_REPLY() : { body: { return_code: 0, stk_nm: '삼성전자' } }));
    await run('api', 'ka10001', '--params', '{"stk_cd":"005930"}', '--json');
    expect(json()).toMatchObject({ stk_nm: '삼성전자' });
    expect(calls.filter((c) => !isTokenCall(c)).map((c) => c.headers['api-id'])).toEqual(['ka10001']);
    out = [];
    await run('api', 'kt14401', '--params', '{"stk_cd":"005930","ord_amt":"5000"}', '--json');
    expect(json()).toMatchObject({ dryRun: true, action: 'api.kt14401', request: { path: '/api/dostk/frac' } });
    expect(calls.filter((c) => !isTokenCall(c))).toHaveLength(1);
  });

  it('reservation, fractional and US reservation writes preview their documented bodies', async () => {
    noNetwork();
    await run('reserve', 'buy', '-s', '005930', '-q', '10', '-p', '70000', '--kind', 'period-fixed', '--start', '2026-12-07', '--end', '2026-12-31', '--exchange', 'nxt', '--json');
    expect(json().request).toEqual({
      apiId: 'kt03311',
      path: '/api/dostk/ordr',
      body: { rsrv_ord_tp: '3', trde_tp: '00', stk_cd: '005930', ord_qty: '10', ord_uv: '70000', strt_dt: '20261207', end_dt: '20261231', dmst_stex_tp: 'NXT' },
    });
    out = [];
    await run('reserve', 'sell', '-s', '005930', '-q', '1', '--credit', '--credit-deal', '88', '--loan-date', '20261120', '--json');
    expect(json().request).toMatchObject({ apiId: 'kt03316', body: { trde_tp: '03', crd_deal_tp: '88', crd_loan_dt: '20261120', ord_uv: '' } });
    out = [];
    await run('reserve', 'cancel', '--registered', '20261207', '--seq', '12', '--kind', 'period-remaining', '--order-date', '20261208', '--json');
    expect(json().request.body).toEqual({ ord_dt: '20261208', rgst_dt: '20261207', rgst_seq: '12', rsrv_ord_tp: '2' });
    out = [];
    await run('frac', 'sell', '-s', '005930', '-q', '0.125', '--json');
    expect(json().request).toEqual({ apiId: 'kt14402', path: '/api/dostk/frac', body: { stk_cd: '005930', ord_qty: '0.125' } });
    out = [];
    await run('us', 'reserve', 'sell', '-s', 'TSLA', '-q', '3', '--exchange', 'nasdaq', '-t', 'moc', '--json');
    expect(json().request).toEqual({
      apiId: 'ust21201',
      path: '/api/us/ordr',
      body: { rsrv_ord_tp: '1', rsrv_strt_dt: '', rsrv_end_dt: '', stex_tp: 'ND', stk_cd: 'TSLA', ord_qty: '3', ord_uv: '', stop_pric: '', trde_tp: '33' },
    });
    out = [];
    await run('order', 'buy', '-s', '005930', '-q', '1', '-p', '70000', '--tif', 'gtp', '--json');
    expect(json().request.body.trde_tp).toBe('40');
  });
});

describe('kiwoom CLI read commands (stubbed network)', () => {
  it('reports missing credentials with a fix', async () => {
    noNetwork();
    await run('market', 'quote', '005930');
    expect(process.exitCode).toBe(1);
    expect(err.join('\n')).toMatch(/missing credentials: appKey \(env KIWOOM_APPKEY\), secretKey \(env KIWOOM_SECRETKEY\)/);
    expect(err.join('\n')).toMatch(/2oolkit config set kiwoom appKey/);
  });

  it('market quote → ka10001 with venue suffix; token cached in TOOLKIT_HOME/cache', async () => {
    fakeCreds();
    const calls = mockFetch((c) => (isTokenCall(c) ? TOKEN_REPLY() : { body: { return_code: 0, stk_cd: '005930_NX', stk_nm: '삼성전자', cur_prc: '+70100' } }));
    await run('market', 'quote', '005930', '--exchange', 'NXT', '--json');
    const tr = calls.find((c) => !isTokenCall(c))!;
    expect(tr).toMatchObject({ url: 'https://api.kiwoom.com/api/dostk/stkinfo', body: { stk_cd: '005930_NX' } });
    expect(tr.headers['api-id']).toBe('ka10001');
    expect(json().stk_nm).toBe('삼성전자');
    expect(fs.existsSync(path.join(home, 'cache', 'kiwoom-token.json'))).toBe(true);
  });

  it('market candles pages to --count and prints the merged payload', async () => {
    fakeCreds();
    const calls = mockFetch((c) => {
      if (isTokenCall(c)) return TOKEN_REPLY();
      const second = c.headers['next-key'] === 'K1';
      return {
        body: { return_code: 0, stk_cd: '005930', stk_dt_pole_chart_qry: second ? [{ dt: '20261202' }, { dt: '20261201' }] : [{ dt: '20261204' }, { dt: '20261203' }] },
        headers: second ? { 'cont-yn': 'Y', 'next-key': 'K2' } : { 'cont-yn': 'Y', 'next-key': 'K1' },
      };
    });
    await run('market', 'candles', '005930', '-i', '1d', '--count', '3', '--date', '2026-12-04', '--json');
    const reqs = calls.filter((c) => !isTokenCall(c));
    expect(reqs).toHaveLength(2);
    expect(reqs[0].body).toEqual({ stk_cd: '005930', base_dt: '20261204', upd_stkpc_tp: '1' });
    expect(reqs[1].headers['cont-yn']).toBe('Y');
    expect(json().stk_dt_pole_chart_qry.map((r: { dt: string }) => r.dt)).toEqual(['20261204', '20261203', '20261202']);
    expect(err.join('\n')).toMatch(/--next-key K2/);
  });

  it('account orders / rank gainers map friendly flags to native codes; --params overrides', async () => {
    fakeCreds();
    const calls = mockFetch((c) => (isTokenCall(c) ? TOKEN_REPLY() : { body: { return_code: 0, oso: [] } }));
    await run('account', 'orders', '-s', 'A005930', '--side', 'buy', '--json');
    await run('rank', 'gainers', '--market', 'kosdaq', '--exchange', 'all', '--params', '{"trde_qty_cnd":"0100"}', '--json');
    await run('sector', 'candles', '001', '-i', '5m', '--json');
    const reqs = calls.filter((c) => !isTokenCall(c));
    expect(reqs[0]).toMatchObject({ headers: { 'api-id': 'ka10075' }, body: { all_stk_tp: '1', trde_tp: '2', stk_cd: '005930', stex_tp: '0' } });
    expect(reqs[1].headers['api-id']).toBe('ka10027');
    expect(reqs[1].body).toEqual({
      mrkt_tp: '101',
      sort_tp: '1',
      trde_qty_cnd: '0100',
      stk_cnd: '0',
      crd_cnd: '0',
      updown_incls: '1',
      pric_cnd: '0',
      trde_prica_cnd: '0',
      stex_tp: '3',
    });
    expect(reqs[2]).toMatchObject({ headers: { 'api-id': 'ka20005' }, body: { inds_cd: '001', tic_scope: '5' } });
  });

  it('market candles --regular uses the 정규장 TR; --params keeps JSON values (arrays) intact', async () => {
    fakeCreds();
    const calls = mockFetch((c) => (isTokenCall(c) ? TOKEN_REPLY() : { body: { return_code: 0, result_list: [{ dt: '20261204', cur_prc: '70000' }] } }));
    await run('market', 'candles', '005930', '-i', '1d', '--regular', '--date', '20261204', '--json');
    const req = calls.filter((c) => !isTokenCall(c))[0];
    expect(req.headers['api-id']).toBe('ka11081');
    expect(req.body).toEqual({ stk_cd: '005930', base_dt: '20261204', upd_stkpc_tp: '1' });
    out = [];
    await run('us', 'info', 'AAPL', '--params', '{"input_list":[{"stex_tp":"ND","stk_cd":"AAPL"}]}', '--json');
    expect(calls.filter((c) => !isTokenCall(c))[1].body.input_list).toEqual([{ stex_tp: 'ND', stk_cd: 'AAPL' }]);
  });

  it('api <id> --all follows continuation for read TRs', async () => {
    fakeCreds();
    const calls = mockFetch((c) => {
      if (isTokenCall(c)) return TOKEN_REPLY();
      const page = c.headers['next-key'] ? 2 : 1;
      return { body: { return_code: 0, list: [{ code: `p${page}` }] }, headers: page === 1 ? { 'cont-yn': 'Y', 'next-key': 'N2' } : {} };
    });
    await run('api', 'listDomesticStocks', '--params', '{"mrkt_tp":"0"}', '--all', '--json');
    expect(json().list).toEqual([{ code: 'p1' }, { code: 'p2' }]);
    expect(calls.filter((c) => !isTokenCall(c)).map((c) => c.headers['api-id'])).toEqual(['ka10099', 'ka10099']);
  });

  it('hints from the embedded code when the server sends a generic one (guide: 1904 → user code 7)', async () => {
    fakeCreds();
    mockFetch((c) => (isTokenCall(c) ? TOKEN_REPLY() : { body: { return_code: 7, return_msg: '주문에 실패했습니다[1904:NXT 주문 불가 종목입니다. 종목코드=005930]' } }));
    await run('api', 'ka10001', '--params', '{"stk_cd":"005930_NX"}');
    expect(err.join('\n')).toMatch(/1904/);
    expect(err.join('\n')).toMatch(/--exchange KRX/);
  });

  it('explains well-known Kiwoom codes (8104: not in mock trading)', async () => {
    fakeCreds();
    process.env.KIWOOM_ENV = 'mock';
    mockFetch((c) => (isTokenCall(c) ? TOKEN_REPLY() : { body: { return_code: 8104, return_msg: '모의투자에서 지원하지 않는 API 입니다.' } }));
    await run('us', 'quote', 'NVDA', '--exchange', 'ND');
    expect(err.join('\n')).toMatch(/8104/);
    expect(err.join('\n')).toMatch(/config set kiwoom env real/);
  });

  it('spec commands work offline', async () => {
    noNetwork();
    await run('spec', 'show', 'kt10007', '--json');
    expect(json()).toMatchObject({ id: 'kt10007', path: '/api/dostk/crdordr', write: true });
    out = [];
    await run('spec', 'list', '--writes', '--json');
    expect(json()).toHaveLength(31);
  });
});
