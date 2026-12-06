import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExchangeError } from '../../../core/errors';
import { KiwoomClient } from '../client';
import { credentialFingerprint, FileTokenStore, MemoryTokenStore, parseKiwoomExpiry, type KiwoomToken } from '../token';
import { isTokenCall, mockFetch, socketFactory, flush, TOKEN_REPLY, type FetchCall } from './helpers';

const CREDS = { appKey: 'APPKEY-1234567890', secretKey: 'SECRET-abcdefghij' };
const fast = { pageDelayMs: 0, rateLimitBackoffMs: 0 };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('kiwoom token', () => {
  it('parses expires_dt as KST', () => {
    expect(new Date(parseKiwoomExpiry('20241107083713')).toISOString()).toBe('2024-11-06T23:37:13.000Z');
    expect(parseKiwoomExpiry('bad')).toBeNaN();
  });

  it('issues once (au10001 body), then reuses the cached token across clients sharing a store', async () => {
    const calls = mockFetch((c) => (isTokenCall(c) ? TOKEN_REPLY('TKN1') : { body: { return_code: 0, stk_nm: '삼성전자' } }));
    const store = new MemoryTokenStore();
    const a = new KiwoomClient(CREDS, { tokenStore: store, ...fast });
    await a.getDomesticStockInfo({ stk_cd: '005930' });
    const b = new KiwoomClient(CREDS, { tokenStore: store, ...fast });
    await b.tr('ka10001', { stk_cd: '005930' });

    const tokenCalls = calls.filter(isTokenCall);
    expect(tokenCalls).toHaveLength(1);
    expect(tokenCalls[0].url).toBe('https://api.kiwoom.com/oauth2/token');
    expect(tokenCalls[0].method).toBe('POST');
    expect(tokenCalls[0].headers['Content-Type']).toBe('application/json;charset=UTF-8');
    expect(tokenCalls[0].body).toEqual({ grant_type: 'client_credentials', appkey: CREDS.appKey, secretkey: CREDS.secretKey });
    expect(store.load(`real:${credentialFingerprint(CREDS.appKey, CREDS.secretKey)}`)?.token).toBe('TKN1');
    expect(calls.filter((c) => !isTokenCall(c)).every((c) => c.headers.authorization === 'Bearer TKN1')).toBe(true);
  });

  it('re-issues when the cached token is within the refresh margin, and keys the cache by env + credentials', async () => {
    const calls = mockFetch((c) => (isTokenCall(c) ? TOKEN_REPLY('FRESH') : { body: { return_code: 0 } }));
    const store = new MemoryTokenStore();
    const key = `mock:${credentialFingerprint(CREDS.appKey, CREDS.secretKey)}`;
    const stale: KiwoomToken = { token: 'OLD', tokenType: 'bearer', expiresDt: '', expiresAt: Date.now() + 60_000, env: 'mock', issuedAt: 0 };
    store.save(key, stale);
    const c = new KiwoomClient(CREDS, { env: 'mock', tokenStore: store, ...fast });
    expect(await c.getAccessToken()).toBe('FRESH');
    expect(calls[0].url).toBe('https://mockapi.kiwoom.com/oauth2/token');
    // a token cached for other credentials is never used
    const other = new KiwoomClient({ appKey: 'X', secretKey: 'Y' }, { env: 'mock', tokenStore: store, ...fast });
    await other.getAccessToken();
    expect(calls.filter(isTokenCall)).toHaveLength(2);
  });

  it('shares one issuance between concurrent callers', async () => {
    const calls = mockFetch(() => TOKEN_REPLY());
    const c = new KiwoomClient(CREDS, fast);
    const tokens = await Promise.all([c.getAccessToken(), c.getAccessToken(), c.getAccessToken()]);
    expect(tokens).toEqual(['TKN1', 'TKN1', 'TKN1']);
    expect(calls).toHaveLength(1);
  });

  it('on 8005 (invalid token) clears the cache, re-issues and retries once', async () => {
    let n = 0;
    const calls = mockFetch((c) => {
      if (isTokenCall(c)) return TOKEN_REPLY(`T${++n}`);
      return c.headers.authorization === 'Bearer T1'
        ? { body: { return_code: 3, return_msg: '[8005:Token이 유효하지 않습니다]' } }
        : { body: { return_code: 0, ok: true } };
    });
    const c = new KiwoomClient(CREDS, fast);
    const data = await c.call('ka10001', { stk_cd: '005930' });
    expect(data.ok).toBe(true);
    expect(calls.map((x) => (isTokenCall(x) ? 'token' : x.headers.authorization))).toEqual(['token', 'Bearer T1', 'token', 'Bearer T2']);
  });

  it('a fixed accessToken skips issuance and auth retry', async () => {
    const calls = mockFetch(() => ({ status: 401, body: { return_code: 8005, return_msg: 'Token이 유효하지 않습니다' } }));
    const c = new KiwoomClient({}, { accessToken: 'GIVEN', ...fast });
    await expect(c.call('ka10001', { stk_cd: '005930' })).rejects.toMatchObject({ name: 'ExchangeError', code: 8005 });
    expect(calls).toHaveLength(1);
    expect(calls[0].headers.authorization).toBe('Bearer GIVEN');
  });

  it('revokes (au10002) the cached token and forgets it', async () => {
    const calls = mockFetch((c) => (isTokenCall(c) ? TOKEN_REPLY('TKN1') : { body: { return_code: 0, return_msg: '정상' } }));
    const store = new MemoryTokenStore();
    const c = new KiwoomClient(CREDS, { tokenStore: store, ...fast });
    await c.getAccessToken();
    await c.revokeToken();
    const revoke = calls.find((x) => x.url.endsWith('/oauth2/revoke'))!;
    expect(revoke.body).toEqual({ appkey: CREDS.appKey, secretkey: CREDS.secretKey, token: 'TKN1' });
    expect(await c.getCachedToken()).toBeUndefined();
  });

  it('surfaces token errors with the server code, never the token', async () => {
    mockFetch(() => ({ body: { return_code: 8001, return_msg: 'App Key와 Secret Key 검증에 실패했습니다' } }));
    await expect(new KiwoomClient(CREDS, fast).getAccessToken()).rejects.toMatchObject({ code: 8001 });
    await expect(new KiwoomClient({}, fast).getAccessToken()).rejects.toThrow(/appKey and secretKey are required/);
  });

  it('FileTokenStore persists tokens 0600 and tolerates a missing/corrupt file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiwoom-token-'));
    const file = path.join(dir, 'cache', 'kiwoom-token.json');
    const store = new FileTokenStore(file);
    expect(store.load('k')).toBeUndefined();
    const t: KiwoomToken = { token: 'abc', tokenType: 'bearer', expiresDt: '20991231235959', expiresAt: 4102444799000, env: 'real', issuedAt: 1 };
    store.save('k', t);
    expect(new FileTokenStore(file).load('k')).toEqual(t);
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    store.clear('k');
    expect(store.load('k')).toBeUndefined();
    fs.writeFileSync(file, 'not json');
    expect(store.load('k')).toBeUndefined();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('kiwoom request transport', () => {
  it('POSTs the native body with api-id / authorization headers and no continuation headers on page 1', async () => {
    const calls = mockFetch((c) => (isTokenCall(c) ? TOKEN_REPLY() : { body: { return_code: 0, return_msg: 'ok', ord_no: '0000018' } }));
    const c = new KiwoomClient(CREDS, fast);
    const res = await c.buy({ symbol: '005930', qty: '1', price: '70000' });
    expect(res.ord_no).toBe('0000018');
    const call = calls[1];
    expect(call.url).toBe('https://api.kiwoom.com/api/dostk/ordr');
    expect(call.method).toBe('POST');
    expect(call.headers['api-id']).toBe('kt10000');
    expect(call.headers['Content-Type']).toBe('application/json;charset=UTF-8');
    expect(call.headers['cont-yn']).toBeUndefined();
    expect(call.headers['next-key']).toBeUndefined();
    expect(call.body).toEqual({ dmst_stex_tp: 'KRX', stk_cd: '005930', ord_qty: '1', ord_uv: '70000', trde_tp: '0', cond_uv: '' });
  });

  it('throws ExchangeError for return_code ≠ 0; treats 20 (no data) as an empty result for queries', async () => {
    mockFetch((c) => {
      if (isTokenCall(c)) return TOKEN_REPLY();
      if (c.headers['api-id'] === 'ka10001') return { body: { return_code: 1902, return_msg: '종목 정보가 없습니다' } };
      return { body: { return_code: 20, return_msg: '[2000] 관련자료가 없습니다', oso: [] } };
    });
    const c = new KiwoomClient(CREDS, fast);
    const err = await c.call('ka10001', { stk_cd: '999999' }).catch((e) => e);
    expect(err).toBeInstanceOf(ExchangeError);
    expect(err.code).toBe(1902);
    expect((await c.call('ka10075', { all_stk_tp: '0', trde_tp: '0', stex_tp: '0' })).oso).toEqual([]);
  });

  it('maps HTTP errors with a Kiwoom body to ExchangeError', async () => {
    mockFetch((c) => (isTokenCall(c) ? TOKEN_REPLY() : { status: 500, body: { return_code: 1999, return_msg: '예기치 못한 에러' } }));
    await expect(new KiwoomClient(CREDS, fast).call('ka10001', { stk_cd: '005930' })).rejects.toMatchObject({ code: 1999 });
  });

  it('retries rate-limited queries but never orders', async () => {
    let queries = 0;
    let orders = 0;
    mockFetch((c) => {
      if (isTokenCall(c)) return TOKEN_REPLY();
      if (c.headers['api-id'] === 'kt10000') {
        orders++;
        return { status: 429, body: { return_code: 1700, return_msg: '허용된 API 요청 개수를 초과하였습니다' } };
      }
      queries++;
      return queries < 3 ? { status: 429, body: { return_code: 1700, return_msg: 'rate' } } : { body: { return_code: 0, ok: 1 } };
    });
    const c = new KiwoomClient(CREDS, fast);
    expect((await c.call('ka10001', { stk_cd: '005930' })).ok).toBe(1);
    expect(queries).toBe(3);
    await expect(c.buy({ symbol: '005930', qty: '1' })).rejects.toMatchObject({ code: 1700 });
    expect(orders).toBe(1);
  });

  it('rejects unknown api-ids and the OAuth ids', async () => {
    const c = new KiwoomClient(CREDS, fast);
    await expect(c.call('ka99999')).rejects.toThrow(/unknown api-id/);
    await expect(c.call('au10001')).rejects.toThrow(/issueToken/);
  });
});

describe('kiwoom transport details (official SDK rules + probe-observed formats)', () => {
  it('generic code 3 with an embedded [8005:…] (as the server answers an invalid token) re-issues and retries an order once', async () => {
    let n = 0;
    const calls = mockFetch((c) => {
      if (isTokenCall(c)) return TOKEN_REPLY(`T${++n}`);
      // exact body seen from mockapi.kiwoom.com for an invalid token (probe 2026-12-05)
      return c.headers.authorization === 'Bearer T1'
        ? { body: { return_msg: '인증에 실패했습니다[8005:Token이 유효하지 않습니다]', return_code: 3 }, headers: { 'cont-yn': 'N', 'next-key': '', 'resp-cnt': '0' } }
        : { body: { return_code: 0, ord_no: '0000019' } };
    });
    const c = new KiwoomClient(CREDS, fast);
    expect((await c.sell({ symbol: '005930', qty: '1', price: '70000' })).ord_no).toBe('0000019');
    const orders = calls.filter((x) => !isTokenCall(x));
    expect(orders.map((x) => x.headers.authorization)).toEqual(['Bearer T1', 'Bearer T2']);
    expect(orders[1].body).toEqual(orders[0].body);
  });

  it('rate limit reported as user code 5 with [1700:…] embedded (guide error table) is retried for queries', async () => {
    let n = 0;
    mockFetch((c) => {
      if (isTokenCall(c)) return TOKEN_REPLY();
      n++;
      return n === 1 ? { body: { return_code: 5, return_msg: '요청 제한[1700:허용된 API 요청 개수를 초과하였습니다. 유량=5, API ID=ka10001]' } } : { body: { return_code: 0, ok: 1 } };
    });
    expect((await new KiwoomClient(CREDS, fast).call('ka10001', { stk_cd: '005930' })).ok).toBe(1);
    expect(n).toBe(2);
  });

  it('a second auth failure is surfaced (one retry only)', async () => {
    mockFetch((c) => (isTokenCall(c) ? TOKEN_REPLY() : { body: { return_code: 8005, return_msg: 'Token이 유효하지 않습니다' } }));
    await expect(new KiwoomClient(CREDS, fast).call('ka10001', { stk_cd: '005930' })).rejects.toMatchObject({ code: 8005 });
  });

  it('accepts return_code as a string ("0"); cont-yn N with an empty next-key means no more pages', async () => {
    mockFetch((c) => (isTokenCall(c) ? TOKEN_REPLY() : { body: { return_code: '0', return_msg: 'ok' }, headers: { 'cont-yn': 'N', 'next-key': '' } }));
    const page = await new KiwoomClient(CREDS, fast).request('ka10001', { stk_cd: '005930' });
    expect(page).toMatchObject({ contYn: false, nextKey: '' });
  });

  it('return_code 20 is an empty result for queries only — a write with 20 fails', async () => {
    mockFetch((c) => (isTokenCall(c) ? TOKEN_REPLY() : { body: { return_code: 20, return_msg: '[2000] 관련자료가 없습니다' } }));
    const c = new KiwoomClient(CREDS, fast);
    await expect(c.cancelOrder({ symbol: '005930', orderId: '0000123' })).rejects.toMatchObject({ code: 20 });
  });

  it('input-validation codes (1511/1517) carry the server message and the payload', async () => {
    mockFetch((c) =>
      isTokenCall(c) ? TOKEN_REPLY() : { body: { return_code: 1511, return_msg: '필수 입력 값에 값이 존재하지 않습니다. 필수입력 파라미터=trde_tp' } },
    );
    const err = await new KiwoomClient(CREDS, fast).call('kt10000', { stk_cd: '005930' }).catch((e) => e);
    expect(err).toBeInstanceOf(ExchangeError);
    expect(err).toMatchObject({ code: 1511, message: expect.stringContaining('trde_tp') });
  });

  it('routes the newer order TRs to their documented paths with the exact bodies', async () => {
    const calls = mockFetch((c) => (isTokenCall(c) ? TOKEN_REPLY() : { body: { return_code: 0 } }));
    const c = new KiwoomClient(CREDS, fast);
    await c.placeReserveOrder({ side: 'buy', symbol: '005930', qty: '1', price: '300000' });
    await c.cancelReserveOrder({ orderDate: '20261207', registeredDate: '20261207', seq: '3', kind: 'once' });
    await c.modifyReservePrice({ registeredDate: '20261207', seq: '3', symbol: '005930', price: '301000', kind: 'once' });
    await c.modifyReserveEndDate({ registeredDate: '20261207', seq: '4', symbol: '005930', start: '20261207', end: '20261218', kind: 'period-remaining' });
    await c.buyFractional({ symbol: '005930', amount: '5000' });
    await c.sellFractional({ symbol: '005930', qty: '0.5' });
    await c.cancelFractional({ symbol: '005930', requestNo: '4', executionDate: '20261207' });
    await c.placeUsReserveOrder({ side: 'buy', symbol: 'NVDA', exchange: 'ND', qty: '1', price: '200' });
    await c.cancelUsReserveOrder({ symbol: 'NVDA', exchange: 'ND', reservationNo: '26', date: '20261207' });
    const sent = calls.filter((x) => !isTokenCall(x)).map((x) => `${x.headers['api-id']} ${x.url.replace('https://api.kiwoom.com', '')}`);
    expect(sent).toEqual([
      'kt03311 /api/dostk/ordr',
      'kt03313 /api/dostk/ordr',
      'kt03320 /api/dostk/ordr',
      'kt03321 /api/dostk/ordr',
      'kt14401 /api/dostk/frac',
      'kt14402 /api/dostk/frac',
      'kt14403 /api/dostk/frac',
      'ust21200 /api/us/ordr',
      'ust21203 /api/us/ordr',
    ]);
    expect(calls[5].body).toEqual({ stk_cd: '005930', ord_amt: '5000' });
  });

  it('never retries a rate-limited reservation or fractional order', async () => {
    let n = 0;
    mockFetch((c) => {
      if (isTokenCall(c)) return TOKEN_REPLY();
      n++;
      return { status: 429, body: { return_code: 1700, return_msg: '허용된 API 요청 개수를 초과하였습니다' } };
    });
    const c = new KiwoomClient(CREDS, fast);
    await expect(c.buyFractional({ symbol: '005930', amount: '1000' })).rejects.toMatchObject({ code: 1700 });
    await expect(c.placeReserveOrder({ side: 'sell', symbol: '005930', qty: '1' })).rejects.toMatchObject({ code: 1700 });
    expect(n).toBe(2);
  });

  it('passes JSON-valued fields through untouched (ka10103 input_list, usa20512 stk_cd)', async () => {
    const calls = mockFetch((c) => (isTokenCall(c) ? TOKEN_REPLY() : { body: { return_code: 0, result_list: [] } }));
    const c = new KiwoomClient(CREDS, fast);
    await c.getDomesticStockMemo({ input_list: [{ stk_cd: '005930' }, { stk_cd: '000660' }] });
    await c.tr('usa20512', { stex_tp: '0', stk_cd: [{ stex_tp: 'NY', stk_cd: 'BA' }], tm: '1' });
    expect(calls[1].body).toEqual({ input_list: [{ stk_cd: '005930' }, { stk_cd: '000660' }] });
    expect(calls[2].body.stk_cd).toEqual([{ stex_tp: 'NY', stk_cd: 'BA' }]);
  });
});

describe('kiwoom paging (cont-yn / next-key)', () => {
  function pagedServer(pages: Array<Record<string, unknown>>): FetchCall[] {
    return mockFetch((c) => {
      if (isTokenCall(c)) return TOKEN_REPLY();
      const idx = c.headers['next-key'] ? Number(c.headers['next-key'].replace('K', '')) : 0;
      const more = idx < pages.length - 1;
      return { body: { return_code: 0, ...pages[idx] }, headers: more ? { 'cont-yn': 'Y', 'next-key': `K${idx + 1}` } : { 'cont-yn': 'N' } };
    });
  }

  it('returns continuation headers for a single page and sends them back when asked', async () => {
    const calls = pagedServer([{ cntr: [1] }, { cntr: [2] }]);
    const c = new KiwoomClient(CREDS, fast);
    const p1 = await c.request('ka10076', { qry_tp: '0', sell_tp: '0', stex_tp: '0' });
    expect(p1).toMatchObject({ apiId: 'ka10076', contYn: true, nextKey: 'K1' });
    const p2 = await c.request('ka10076', { qry_tp: '0', sell_tp: '0', stex_tp: '0' }, { contYn: 'Y', nextKey: p1.nextKey });
    expect(p2).toMatchObject({ contYn: false, data: { cntr: [2] } });
    expect(calls[2].headers['cont-yn']).toBe('Y');
    expect(calls[2].headers['next-key']).toBe('K1');
  });

  it('callAll concatenates the documented list across pages, scalars from the last page', async () => {
    const calls = pagedServer([
      { stk_cd: '005930', stk_dt_pole_chart_qry: [{ dt: '3' }, { dt: '2' }] },
      { stk_cd: '005930', stk_dt_pole_chart_qry: [{ dt: '1' }] },
      { stk_cd: '005930', stk_dt_pole_chart_qry: [{ dt: '0' }] },
    ]);
    const c = new KiwoomClient(CREDS, fast);
    const res = await c.callAll('ka10081', { stk_cd: '005930', base_dt: '20261204', upd_stkpc_tp: '1' });
    expect(res.pages).toBe(3);
    expect(res.contYn).toBe(false);
    expect((res.data.stk_dt_pole_chart_qry as Array<{ dt: string }>).map((r) => r.dt)).toEqual(['3', '2', '1', '0']);
    expect(calls.filter((x) => !isTokenCall(x)).map((x) => x.headers['next-key'] ?? '-')).toEqual(['-', 'K1', 'K2']);
    // the same request body is sent on every page
    expect(new Set(calls.filter((x) => !isTokenCall(x)).map((x) => JSON.stringify(x.body))).size).toBe(1);
  });

  it('stops at maxPages / maxRows and reports the resume cursor', async () => {
    pagedServer([{ cntr: [1, 2] }, { cntr: [3, 4] }, { cntr: [5] }]);
    const c = new KiwoomClient(CREDS, fast);
    const capped = await c.callAll('ka10076', {}, { maxPages: 2 });
    expect(capped).toMatchObject({ pages: 2, contYn: true, nextKey: 'K2', data: { cntr: [1, 2, 3, 4] } });
    const rows = await c.callAll('ka10076', {}, { maxRows: 1 });
    expect(rows.pages).toBe(1);
    expect(await c.call('ka10076', {}, { all: true })).toMatchObject({ cntr: [1, 2, 3, 4, 5] });
  });

  it('getCandles pages until count and trims', async () => {
    const calls = pagedServer([
      { stk_min_pole_chart_qry: [{ cntr_tm: '20261204100300' }, { cntr_tm: '20261204100200' }] },
      { stk_min_pole_chart_qry: [{ cntr_tm: '20261204100100' }, { cntr_tm: '20261204100000' }] },
      { stk_min_pole_chart_qry: [{ cntr_tm: 'never' }] },
    ]);
    const c = new KiwoomClient(CREDS, fast);
    const res = await c.getCandles({ symbol: '005930', interval: '1m', count: 3 });
    expect(res.apiId).toBe('ka10080');
    expect(res.rows.map((r) => r.cntr_tm)).toEqual(['20261204100300', '20261204100200', '20261204100100']);
    expect(res).toMatchObject({ pages: 2, contYn: true, nextKey: 'K2' });
    expect(calls[1].body).toEqual({ stk_cd: '005930', tic_scope: '1', upd_stkpc_tp: '1' });
    // resume from the cursor
    const more = await c.getCandles({ symbol: '005930', interval: '1m', nextKey: res.nextKey });
    expect(more.rows).toEqual([{ cntr_tm: 'never' }]);
  });

  it('pauses pageDelayMs between pages', async () => {
    pagedServer([{ cntr: [1] }, { cntr: [2] }]);
    const c = new KiwoomClient(CREDS, { ...fast, pageDelayMs: 40 });
    const t0 = Date.now();
    await c.callAll('ka10076', {});
    expect(Date.now() - t0).toBeGreaterThanOrEqual(35);
  });

  it('resolves the US exchange via usa10098 once', async () => {
    const calls = mockFetch((c) => {
      if (isTokenCall(c)) return TOKEN_REPLY();
      if (c.headers['api-id'] === 'usa10098') return { body: { return_code: 0, list: [{ stex_tp: 'ND', stk_cd: 'NVDA' }] } };
      return { body: { return_code: 0, result_list: [] } };
    });
    const c = new KiwoomClient(CREDS, fast);
    await c.getUsCandles({ symbol: 'nvda', interval: '1d' });
    await c.getUsCandles({ symbol: 'NVDA', interval: '1w' });
    expect(calls.filter((x) => x.headers['api-id'] === 'usa10098')).toHaveLength(1);
    expect(calls.at(-1)!.body).toEqual({ stex_tp: 'ND', stk_cd: 'NVDA', upd_stkpc_tp: '1', exrt_appl_tp: '0' });
    expect(calls.at(-1)!.url).toBe('https://api.kiwoom.com/api/us/chart');
  });
});

describe('kiwoom condition-search TRs over the WebSocket', () => {
  it('call("ka10171") logs in, sends CNSRLST and returns the reply', async () => {
    mockFetch(() => TOKEN_REPLY('WSTOKEN'));
    const { sockets, create } = socketFactory();
    const c = new KiwoomClient(CREDS, { ...fast, createSocket: create });
    const p = c.call('ka10171');
    await flush();
    await flush();
    const s = sockets[0];
    // the guide's single WebSocket path (svcUri of ka10171 … usa20291 and every realtime type)
    expect(s.url).toBe('wss://api.kiwoom.com:10000/api/websocket');
    s.open();
    expect(s.sent[0]).toEqual({ trnm: 'LOGIN', token: 'WSTOKEN' });
    s.push({ trnm: 'LOGIN', return_code: 0 });
    await flush();
    expect(s.sent[1]).toEqual({ trnm: 'CNSRLST' });
    s.push({ trnm: 'CNSRLST', return_code: 0, data: [['0', '조건1']] });
    expect((await p).data).toEqual([['0', '조건1']]);
    expect(s.terminated).toBe(true);
  });

  it('paged ka10172 puts cont_yn/next_key in the body; US uses GCNSR* on the same path (legacy path selectable)', async () => {
    mockFetch(() => TOKEN_REPLY());
    const { sockets, create } = socketFactory();
    const c = new KiwoomClient(CREDS, { ...fast, createSocket: create, wsPath: '/api/us/websocket' });
    const p = c.request('ka10172', { seq: '4', search_type: '0', stex_tp: 'K' }, { contYn: 'Y', nextKey: 'NK' });
    await flush();
    await flush();
    sockets[0].open();
    sockets[0].push({ trnm: 'LOGIN', return_code: 0 });
    await flush();
    // the guide requires a condition list (ka10171) on the connection before a search
    expect(sockets[0].sent[1]).toEqual({ trnm: 'CNSRLST' });
    sockets[0].push({ trnm: 'CNSRLST', return_code: 0, data: [['4', 'cond']] });
    await flush();
    expect(sockets[0].sent[2]).toEqual({ seq: '4', search_type: '0', stex_tp: 'K', trnm: 'CNSRREQ', cont_yn: 'Y', next_key: 'NK' });
    sockets[0].push({ trnm: 'CNSRREQ', return_code: 0, cont_yn: 'Y', next_key: 'NK2', data: [] });
    expect(await p).toMatchObject({ contYn: true, nextKey: 'NK2' });

    const q = c.call('usa20280');
    await flush();
    await flush();
    expect(sockets[1].url).toBe('wss://api.kiwoom.com:10000/api/us/websocket');
    sockets[1].open();
    sockets[1].push({ trnm: 'LOGIN', return_code: 0 });
    await flush();
    expect(sockets[1].sent[1]).toEqual({ trnm: 'GCNSRLST' });
    sockets[1].push({ trnm: 'GCNSRLST', return_code: 0, data: [] });
    await q;
  });
});
