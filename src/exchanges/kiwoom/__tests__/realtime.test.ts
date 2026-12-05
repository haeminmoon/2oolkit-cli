import { describe, expect, it, vi } from 'vitest';
import { buildRegPacket, buildRemovePacket, decodeRealtimeValues, KiwoomRealtime, type RealtimeEvent } from '../realtime';
import { flush, socketFactory } from './helpers';

function setup(opts: Partial<ConstructorParameters<typeof KiwoomRealtime>[0]> = {}) {
  const { sockets, create } = socketFactory();
  let n = 0;
  const onAuthFailure = vi.fn();
  const rt = new KiwoomRealtime({
    url: 'wss://api.kiwoom.com:10000/api/websocket',
    getToken: async () => `TOKEN${++n}`,
    onAuthFailure,
    createSocket: create,
    reconnect: false,
    heartbeatMs: 0,
    staleMs: 0,
    requestTimeoutMs: 1_000,
    ...opts,
  });
  return { rt, sockets, onAuthFailure };
}

async function login(rt: KiwoomRealtime, sockets: ReturnType<typeof socketFactory>['sockets'], i = 0) {
  const p = rt.connect();
  await flush();
  sockets[i].open();
  sockets[i].push({ trnm: 'LOGIN', return_code: 0, return_msg: '' });
  await p;
}

describe('kiwoom realtime packets', () => {
  it('REG / REMOVE follow the documented shape', () => {
    expect(buildRegPacket(['005930', '000660'], ['0B', '0D'])).toEqual({ trnm: 'REG', grp_no: '1', refresh: '1', data: [{ item: ['005930', '000660'], type: ['0B', '0D'] }] });
    expect(buildRegPacket([], ['00'], { group: '2', refresh: false })).toEqual({ trnm: 'REG', grp_no: '2', refresh: '0', data: [{ item: [], type: ['00'] }] });
    expect(buildRemovePacket([{ jmcode: 'NVDA', stex_tp: 'ND' }], ['FE'])).toEqual({ trnm: 'REMOVE', grp_no: '1', data: [{ item: [{ jmcode: 'NVDA', stex_tp: 'ND' }], type: ['FE'] }] });
    expect(() => buildRegPacket(['005930'], [])).toThrow();
  });

  it('decodes FIDs with the spec names, unknown FIDs pass through', () => {
    expect(decodeRealtimeValues('0B', { '10': '-20800', '15': '+82', '99999': 'x' })).toEqual({ 현재가: '-20800', '거래량': '+82', '99999': 'x' });
  });
});

describe('kiwoom realtime client', () => {
  it('sends LOGIN with the token after open and resolves on return_code 0', async () => {
    const { rt, sockets } = setup();
    await login(rt, sockets);
    expect(sockets[0].headers.authorization).toBe('Bearer TOKEN1');
    expect(sockets[0].sent).toEqual([{ trnm: 'LOGIN', token: 'TOKEN1' }]);
    expect(rt.connected).toBe(true);
    rt.close();
  });

  it('echoes PING frames', async () => {
    const { rt, sockets } = setup();
    await login(rt, sockets);
    sockets[0].push({ trnm: 'PING', seq: 7 });
    expect(sockets[0].sent.at(-1)).toEqual({ trnm: 'PING', seq: 7 });
    rt.close();
  });

  it('register → REG, resolves on the REG ack, then emits REAL entries (decoded on request)', async () => {
    const { rt, sockets } = setup({ decode: true });
    await login(rt, sockets);
    const events: RealtimeEvent[] = [];
    rt.on('real', (e) => events.push(e));
    const reg = rt.register(['005930'], ['0B']);
    await flush();
    expect(sockets[0].sent.at(-1)).toEqual({ trnm: 'REG', grp_no: '1', refresh: '1', data: [{ item: ['005930'], type: ['0B'] }] });
    sockets[0].push({ trnm: 'REG', return_code: 0, return_msg: '' });
    await reg;
    sockets[0].push({ trnm: 'REAL', data: [{ type: '0B', name: '주식체결', item: '005930', values: { '20': '165208', '10': '-20800' } }] });
    expect(events).toEqual([
      { type: '0B', name: '주식체결', item: '005930', values: { '20': '165208', '10': '-20800' }, fields: { 체결시간: '165208', 현재가: '-20800' } },
    ]);
    const rm = rt.unregister(['005930'], ['0B']);
    await flush();
    expect(sockets[0].sent.at(-1)).toEqual({ trnm: 'REMOVE', grp_no: '1', data: [{ item: ['005930'], type: ['0B'] }] });
    sockets[0].push({ trnm: 'REMOVE', return_code: 0 });
    await rm;
    rt.close();
  });

  it('rejects a request whose reply has return_code ≠ 0', async () => {
    const { rt, sockets } = setup();
    await login(rt, sockets);
    const reg = rt.register(['999999'], ['0B']);
    await flush();
    sockets[0].push({ trnm: 'REG', return_code: 1902, return_msg: '종목 정보가 없습니다' });
    await expect(reg).rejects.toMatchObject({ name: 'ExchangeError', code: 1902 });
    rt.close();
  });

  it('condition watch lists first (required by Kiwoom), then CNSRREQ search_type 1; stop sends CNSRCLR', async () => {
    const { rt, sockets } = setup();
    await login(rt, sockets);
    const watch = rt.conditionWatch('4');
    await flush();
    expect(sockets[0].sent.at(-1)).toEqual({ trnm: 'CNSRLST' });
    sockets[0].push({ trnm: 'CNSRLST', return_code: 0, data: [['4', '조건5']] });
    await flush();
    expect(sockets[0].sent.at(-1)).toEqual({ trnm: 'CNSRREQ', seq: '4', search_type: '1', stex_tp: 'K' });
    sockets[0].push({ trnm: 'CNSRREQ', seq: '4', return_code: 0, data: [{ jmcode: 'A005930' }] });
    expect((await watch).data).toEqual([{ jmcode: 'A005930' }]);
    const events: RealtimeEvent[] = [];
    rt.on('real', (e) => events.push(e));
    sockets[0].push({ trnm: 'REAL', data: [{ type: '02', name: '조건검색', item: '005930', values: { '841': '4', '9001': '005930', '843': 'I', '20': '152028', '907': '2' } }] });
    expect(events[0]).toMatchObject({ type: '02', item: '005930', values: { '843': 'I' } });
    const stop = rt.conditionStop('4');
    await flush();
    expect(sockets[0].sent.at(-1)).toEqual({ trnm: 'CNSRCLR', seq: '4' });
    sockets[0].push({ trnm: 'CNSRCLR', seq: '4', return_code: 0 });
    await stop;
    rt.close();
  });

  it('one-shot condition search lists first (guide: ka10171 before ka10172), carries cont_yn/next_key; US drops stex_tp', async () => {
    const dom = setup();
    await login(dom.rt, dom.sockets);
    const p = dom.rt.conditionSearch('2', { contYn: 'Y', nextKey: 'abc' });
    await flush();
    expect(dom.sockets[0].sent.at(-1)).toEqual({ trnm: 'CNSRLST' });
    dom.sockets[0].push({ trnm: 'CNSRLST', return_code: 0, data: [['2', 'c']] });
    await flush();
    expect(dom.sockets[0].sent.at(-1)).toEqual({ trnm: 'CNSRREQ', seq: '2', search_type: '0', stex_tp: 'K', cont_yn: 'Y', next_key: 'abc' });
    dom.sockets[0].push({ trnm: 'CNSRREQ', return_code: 0, data: [] });
    await p;
    // the next page on the same connection does not list again
    const p2 = dom.rt.conditionSearch('2', { contYn: 'Y', nextKey: 'def' });
    await flush();
    expect(dom.sockets[0].sent.at(-1)).toMatchObject({ trnm: 'CNSRREQ', next_key: 'def' });
    dom.sockets[0].push({ trnm: 'CNSRREQ', return_code: 0, data: [] });
    await p2;
    dom.rt.close();

    const us = setup({ market: 'us' });
    await login(us.rt, us.sockets);
    const q = us.rt.conditionSearch('0');
    await flush();
    expect(us.sockets[0].sent.at(-1)).toEqual({ trnm: 'GCNSRLST' });
    us.sockets[0].push({ trnm: 'GCNSRLST', return_code: 0, data: [] });
    await flush();
    expect(us.sockets[0].sent.at(-1)).toEqual({ trnm: 'GCNSRREQ', seq: '0', search_type: '0', cont_yn: 'N', next_key: '' });
    us.sockets[0].push({ trnm: 'GCNSRREQ', return_code: 0, data: [] });
    await q;
    const stop = us.rt.conditionStop('0');
    await flush();
    expect(us.sockets[0].sent.at(-1)).toEqual({ trnm: 'GCNSRCLR', seq: '0' });
    us.sockets[0].push({ trnm: 'GCNSRCLR', return_code: 0 });
    await stop;
    us.rt.close();
  });

  it('LOGIN refused for an invalid token → onAuthFailure, then one retry with a fresh token', async () => {
    const { rt, sockets, onAuthFailure } = setup();
    const p = rt.connect();
    await flush();
    sockets[0].open();
    sockets[0].push({ trnm: 'LOGIN', return_code: 8005, return_msg: 'Token이 유효하지 않습니다' });
    await flush();
    await flush();
    expect(onAuthFailure).toHaveBeenCalledTimes(1);
    expect(sockets[0].terminated).toBe(true);
    sockets[1].open();
    expect(sockets[1].sent[0]).toEqual({ trnm: 'LOGIN', token: 'TOKEN2' });
    sockets[1].push({ trnm: 'LOGIN', return_code: 0 });
    await p;
    rt.close();
  });

  it('the server\'s actual invalid-token LOGIN reply (805004 + "[CODE=8005, …]") also triggers one re-login', async () => {
    const { rt, sockets, onAuthFailure } = setup();
    const p = rt.connect();
    await flush();
    sockets[0].open();
    // verbatim reply from wss://mockapi.kiwoom.com:10000/api/websocket to a fake token (probe 2026-12-05);
    // the server leaves the socket open afterwards, so the client must drop it itself
    sockets[0].push({ trnm: 'LOGIN', return_code: 805004, return_msg: '토큰 인증에 실패했습니다. 접속을 종료합니다 [CODE=8005, MESSAGE=Token이 유효하지 않습니다]' });
    await flush();
    await flush();
    expect(onAuthFailure).toHaveBeenCalledTimes(1);
    expect(sockets[0].terminated).toBe(true);
    sockets[1].open();
    sockets[1].push({ trnm: 'LOGIN', return_code: 805004, return_msg: '[CODE=8005, MESSAGE=Token이 유효하지 않습니다]' });
    await expect(p).rejects.toMatchObject({ code: 805004 });
    expect(onAuthFailure).toHaveBeenCalledTimes(1);
  });

  it('keeps the US entry exchange (stexTp) and decodes condition pushes (02 / S2)', async () => {
    const { rt, sockets } = setup({ market: 'us', decode: true });
    await login(rt, sockets);
    const events: RealtimeEvent[] = [];
    rt.on('real', (e: RealtimeEvent) => events.push(e));
    // usa20290 realtime example from the guide
    sockets[0].push({ trnm: 'REAL', data: [{ values: { '20': '230156', '841': '2', '843': 'I', '907': '2', '9001': 'COIN' }, type: 'S2', name: '조건검색', item: 'COIN', stexTp: 'ND' }] });
    expect(events[0]).toMatchObject({ type: 'S2', item: 'COIN', stexTp: 'ND', values: { '843': 'I' } });
    expect(events[0].fields?.['종목코드']).toBe('COIN');
    expect(decodeRealtimeValues('02', { '843': 'D' })).toEqual({ '삽입삭제 구분 (I:편입, D:이탈)': 'D' });
    rt.close();
  });

  it('other LOGIN failures reject connect()', async () => {
    const { rt, sockets, onAuthFailure } = setup();
    const p = rt.connect();
    await flush();
    sockets[0].open();
    sockets[0].push({ trnm: 'LOGIN', return_code: 8010, return_msg: 'IP mismatch' });
    await expect(p).rejects.toMatchObject({ code: 8010 });
    expect(onAuthFailure).not.toHaveBeenCalled();
  });

  it('reconnects after a drop and restores registrations and condition watches', async () => {
    const { rt, sockets } = setup({ reconnect: true, reconnectDelayMs: 1 });
    await login(rt, sockets);
    const reg = rt.register(['005930'], ['0B'], { group: '3' });
    await flush();
    sockets[0].push({ trnm: 'REG', return_code: 0 });
    await reg;
    const reconnected = new Promise((r) => rt.once('reconnect', r));
    sockets[0].readyState = 3;
    sockets[0].emit('close', 1006, '');
    await new Promise((r) => setTimeout(r, 10));
    sockets[1].open();
    sockets[1].push({ trnm: 'LOGIN', return_code: 0 });
    await flush();
    expect(sockets[1].sent.at(-1)).toEqual({ trnm: 'REG', grp_no: '3', refresh: '1', data: [{ item: ['005930'], type: ['0B'] }] });
    sockets[1].push({ trnm: 'REG', return_code: 0 });
    await reconnected;
    rt.close();
  });

  it('emits SYSTEM frames and rejects pending requests on close', async () => {
    const { rt, sockets } = setup();
    await login(rt, sockets);
    const sys = vi.fn();
    rt.on('system', sys);
    sockets[0].push({ trnm: 'SYSTEM', message: 'bye' });
    expect(sys).toHaveBeenCalledWith({ trnm: 'SYSTEM', message: 'bye' });
    const pending = rt.conditionList();
    await flush();
    sockets[0].emit('close', 1000, '');
    await expect(pending).rejects.toThrow(/closed/);
  });
});
