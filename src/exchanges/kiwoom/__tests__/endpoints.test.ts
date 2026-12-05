import { describe, expect, it } from 'vitest';
import { KiwoomClient } from '../client';
import { checkParams, findEndpoint, findRealtimeType, getEndpoint, KIWOOM_ENDPOINTS, KIWOOM_REALTIME_TYPES, listEndpoints } from '../endpoints';
import { SPEC_INFO } from '../endpoints.data';

/** The state-changing TRs, by name in the guide (매수/매도/정정/취소주문, 예약주문 등록·취소·정정, 소수점 주문, 환전 신청, 토큰폐기). */
const WRITES = [
  'au10002',
  'kt03311', 'kt03312', 'kt03313', 'kt03315', 'kt03316', 'kt03320', 'kt03321',
  'kt10000', 'kt10001', 'kt10002', 'kt10003', 'kt10006', 'kt10007', 'kt10008', 'kt10009',
  'kt14401', 'kt14402', 'kt14403',
  'kt50000', 'kt50001', 'kt50002', 'kt50003',
  'ust20000', 'ust20001', 'ust20002', 'ust20003', 'ust21200', 'ust21201', 'ust21203', 'ust31302',
];

describe('kiwoom endpoint table integrity', () => {
  it('covers every TR of the guide export (375 = 352 TRs + 23 realtime types) plus the 2 spec-file-only TRs', () => {
    expect(KIWOOM_ENDPOINTS.length).toBe(354);
    expect(SPEC_INFO.endpoints).toBe(354);
    // 23 documented realtime types + the condition-search push types "02" (domestic) and "S2" (US)
    expect(KIWOOM_REALTIME_TYPES.length).toBe(25);
    const byMarket = (m: string) => KIWOOM_ENDPOINTS.filter((e) => e.market === m).length;
    expect(byMarket('auth')).toBe(2);
    expect(byMarket('domestic')).toBe(221);
    expect(byMarket('us')).toBe(131);
    expect(KIWOOM_ENDPOINTS.filter((e) => e.deprecated).map((e) => e.id)).toEqual(['ka10087', 'ka10098']);
  });

  it('has unique api-ids and method names', () => {
    const ids = KIWOOM_ENDPOINTS.map((e) => e.id);
    const fns = KIWOOM_ENDPOINTS.map((e) => e.fn);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(fns).size).toBe(fns.length);
    for (const e of KIWOOM_ENDPOINTS) {
      expect(e.id).toMatch(/^(au|ka|kt|usa|ust)\d{5}$/);
      expect(e.fn).toMatch(/^[a-z][A-Za-z0-9]+$/);
    }
  });

  it('routes each market to its documented path family; WebSocket TRs to /api/websocket', () => {
    for (const e of KIWOOM_ENDPOINTS) {
      if (e.transport === 'ws') expect(e.path).toBe('/api/websocket');
      else if (e.market === 'auth') expect(e.path).toMatch(/^\/oauth2\/(token|revoke)$/);
      else if (e.market === 'domestic') expect(e.path).toMatch(/^\/api\/dostk\/[a-z]+$/);
      else expect(e.path).toMatch(/^\/api\/us\/[a-z]+$/);
    }
    expect(getEndpoint('ka10001').path).toBe('/api/dostk/stkinfo');
    expect(getEndpoint('kt10000').path).toBe('/api/dostk/ordr');
    expect(getEndpoint('kt10006').path).toBe('/api/dostk/crdordr');
    expect(getEndpoint('ka10081').path).toBe('/api/dostk/chart');
    expect(getEndpoint('kt00018').path).toBe('/api/dostk/acnt');
    expect(getEndpoint('ka10014').path).toBe('/api/dostk/shsa');
    expect(getEndpoint('ka10068').path).toBe('/api/dostk/slb');
    expect(getEndpoint('ka90001').path).toBe('/api/dostk/thme');
    expect(getEndpoint('ust20000').path).toBe('/api/us/ordr');
    // added in the guide after the Kiwoom-REST-API spec file
    expect(getEndpoint('kt03311').path).toBe('/api/dostk/ordr');
    expect(getEndpoint('kt14401').path).toBe('/api/dostk/frac');
    expect(getEndpoint('ka14640').path).toBe('/api/dostk/frac');
    expect(getEndpoint('ka11081').path).toBe('/api/dostk/chart');
    expect(getEndpoint('ka00190').path).toBe('/api/dostk/rkinfo');
    expect(getEndpoint('ka10106').path).toBe('/api/dostk/thme');
    expect(getEndpoint('ust21200').path).toBe('/api/us/ordr');
    expect(getEndpoint('usa10103').path).toBe('/api/us/stkinfo');
  });

  it('flags exactly the state-changing TRs as writes (inquiry TRs under 주문 stay reads)', () => {
    expect(KIWOOM_ENDPOINTS.filter((e) => e.write).map((e) => e.id).sort()).toEqual([...WRITES].sort());
    for (const id of ['kt03317', 'kt03318', 'ust21204', 'ust21205', 'kt14404', 'kt14405', 'kt14406', 'kt14407', 'kt14430', 'kt14641', 'ust31490', 'ust31300', 'ust31301']) {
      expect(getEndpoint(id).write, id).toBe(false);
    }
    // every TR whose Korean name says it places/changes/cancels an order or exchanges money is a write
    for (const e of KIWOOM_ENDPOINTS) {
      if (/(매수|매도|정정|취소)\s*주문$|주문\s*(취소|단가 정정)$|종료일자 정정$|환전 신청|토큰폐기/.test(e.name)) expect(e.write, `${e.id} ${e.name}`).toBe(true);
    }
  });

  it('marks condition-search TRs as WebSocket with their fixed trnm', () => {
    const ws = KIWOOM_ENDPOINTS.filter((e) => e.transport === 'ws');
    expect(ws.map((e) => `${e.id}:${e.trnm}`).sort()).toEqual(
      ['ka10171:CNSRLST', 'ka10172:CNSRREQ', 'ka10173:CNSRREQ', 'ka10174:CNSRCLR', 'usa20280:GCNSRLST', 'usa20281:GCNSRREQ', 'usa20290:GCNSRREQ', 'usa20291:GCNSRCLR'].sort(),
    );
  });

  it('keeps the documented request fields, required flags and response list keys', () => {
    expect(getEndpoint('kt10000').fields.map((f) => [f.name, f.required])).toEqual([
      ['dmst_stex_tp', true],
      ['stk_cd', true],
      ['ord_qty', true],
      ['ord_uv', false],
      ['trde_tp', true],
      ['cond_uv', false],
    ]);
    // the guide's current trde_tp list (GTP variants, no 62)
    const trde = getEndpoint('kt10000').fields.find((f) => f.name === 'trde_tp')!.description;
    expect(trde).toContain('40:보통(GTP)');
    expect(trde).toContain('47:최우선(GTP)');
    expect(trde).not.toContain('62:');
    expect(getEndpoint('kt10007').fields.map((f) => f.name)).toContain('crd_loan_dt');
    expect(getEndpoint('ka10081').lists).toEqual(['stk_dt_pole_chart_qry']);
    // weekly list key really is doubled "stk_stk_" (docs + verified live)
    expect(getEndpoint('ka10082').lists).toEqual(['stk_stk_pole_chart_qry']);
    expect(getEndpoint('ka11082').lists).toEqual(['result_list']);
    expect(getEndpoint('kt00018').lists).toEqual(['acnt_evlt_remn_indv_tot']);
    expect(getEndpoint('usa06012').lists).toEqual(['result_list']);
    // required flags tightened by the guide since the spec file
    expect(getEndpoint('ust21100').fields.filter((f) => f.required).map((f) => f.name)).toEqual(['strt_dt', 'end_dt', 'tp', 'krw_repl_skip_yn']);
    expect(getEndpoint('ust21650').fields.filter((f) => f.required).map((f) => f.name)).toEqual(['fr_dt', 'to_dt']);
  });

  it('models array-valued request fields (list children, JSON values)', () => {
    const memo = getEndpoint('ka10103').fields[0];
    expect(memo).toMatchObject({ name: 'input_list', kind: 'list' });
    expect(memo.children?.map((c) => c.name)).toEqual(['stk_cd']);
    expect(getEndpoint('usa10103').fields[0].children?.map((c) => c.name)).toEqual(['stex_tp', 'stk_cd']);
    expect(getEndpoint('usa20512').fields.find((f) => f.name === 'stk_cd')?.kind).toBe('json');
    expect(checkParams(getEndpoint('ka10103'), { input_list: [{ stk_cd: '005930' }, { stk_cd: '000660', x: '1' }] }).unknown).toEqual(['input_list[1].x']);
  });

  it('carries the documented call limit of every guide TR', () => {
    for (const e of KIWOOM_ENDPOINTS) {
      if (e.deprecated) continue;
      expect(e.rateLimit, e.id).toMatch(/^(초당|분당|실시간)/);
    }
    expect(getEndpoint('ust31302').rateLimit).toBe('초당 1회');
    expect(getEndpoint('ust20000').rateLimit).toBe('초당 10회 (피크타임 초당 3회)');
    expect(getEndpoint('ka10171').rateLimit).toContain('실시간 조건검색 10건');
  });

  it('exposes one generated client method per TR (except OAuth, which is issueToken/revokeToken)', () => {
    const proto = KiwoomClient.prototype as unknown as Record<string, unknown>;
    for (const e of KIWOOM_ENDPOINTS) {
      if (e.market === 'auth') continue;
      expect(typeof proto[e.fn], e.fn).toBe('function');
    }
    expect(typeof proto.issueToken).toBe('function');
    expect(typeof proto.revokeToken).toBe('function');
    expect(typeof proto.reserveDomesticStockBuy).toBe('function');
    expect(typeof proto.buyDomesticFractionalStock).toBe('function');
  });

  it('finds TRs by id, method name or kebab alias', () => {
    expect(findEndpoint('KA10001')?.id).toBe('ka10001');
    expect(findEndpoint('getDomesticStockInfo')?.id).toBe('ka10001');
    expect(findEndpoint('get-domestic-stock-info')?.id).toBe('ka10001');
    expect(findEndpoint('buyDomesticStock')?.id).toBe('kt10000');
    expect(findEndpoint('nope')).toBeUndefined();
    expect(() => getEndpoint('nope')).toThrow(/Unknown Kiwoom api-id/);
  });

  it('checks params offline (required present, unknown names)', () => {
    const ep = getEndpoint('ka10081');
    expect(checkParams(ep, { stk_cd: '005930', base_dt: '20261204', upd_stkpc_tp: '1' })).toEqual({ missing: [], unknown: [] });
    const p = checkParams(ep, { stk_cd: '005930', bogus: 1 });
    expect(p.missing.map((f) => f.name)).toEqual(['base_dt', 'upd_stkpc_tp']);
    expect(p.unknown).toEqual(['bogus']);
    // empty string counts as present ("" = all)
    expect(checkParams(getEndpoint('ka10075'), { all_stk_tp: '0', trde_tp: '0', stk_cd: '', stex_tp: '0' }).missing).toEqual([]);
    // the client fills trnm for WebSocket TRs
    expect(checkParams(getEndpoint('ka10172'), { seq: '1', search_type: '0', stex_tp: 'K' }).missing).toEqual([]);
  });

  it('filters the catalogue', () => {
    expect(listEndpoints({ category: 'credit-order' }).map((e) => e.id)).toEqual(['kt10006', 'kt10007', 'kt10008', 'kt10009']);
    expect(listEndpoints({ category: 'fractional' }).map((e) => e.id)).toEqual(['ka14640', 'kt14401', 'kt14402', 'kt14403', 'kt14404', 'kt14405', 'kt14406', 'kt14407', 'kt14430', 'kt14641']);
    expect(listEndpoints({ search: '공매도추이' }).map((e) => e.id)).toEqual(['ka10014']);
    expect(listEndpoints({ market: 'us', writesOnly: true }).length).toBe(8);
  });

  it('carries realtime FID names from the guide', () => {
    expect(findRealtimeType('0B')?.fields['10']).toBe('현재가');
    expect(findRealtimeType('00')?.accountLevel).toBe(true);
    expect(findRealtimeType('FE')?.path).toBe('/api/websocket');
    expect(findRealtimeType('02')?.fields['843']).toMatch(/^삽입삭제 구분/);
    expect(findRealtimeType('S2')?.market).toBe('us');
    // case-sensitive codes: 0g (주식종목정보) vs 0G (ETF NAV)
    expect(findRealtimeType('0g')?.name).toBe('주식종목정보');
    expect(findRealtimeType('0G')?.name).toBe('ETF NAV');
    for (const t of KIWOOM_REALTIME_TYPES) expect(Object.keys(t.fields).length, t.type).toBeGreaterThan(0);
  });
});

/**
 * Drift check against the published guide: openapi.kiwoom.com serves its "JSON 다운로드" export at
 * POST /guide/getApiInfoListAjax (documentation site, no credentials). Every TR there must be in the table with the
 * same path, transport, request fields / required flags and response list keys.
 */
describe.skipIf(!process.env.LIVE)('kiwoom table vs the live API guide (LIVE)', () => {
  interface GuideItem { itemId: string; itemType: string; inptOutputTp: string; headBodyTp: string; esntYn: string }
  interface GuideApi { apiId: string; apiInfo: { svcUri: string; svcTransTp: string; jobTpNm: string; cntrInfo: string | null }; apiTrIo: GuideItem[] }
  const depth = (id: string) => (/^((?:-\s*)*)/.exec(id)?.[1] ?? '').split('-').length - 1;
  const bare = (id: string) => id.replace(/^(?:-\s*)+/, '').trim();

  it('matches every published TR', { timeout: 60_000 }, async (ctx) => {
    const res = await fetch('https://openapi.kiwoom.com/guide/getApiInfoListAjax', { method: 'POST', headers: { 'X-Requested-With': 'XMLHttpRequest' } });
    // During Kiwoom's scheduled maintenance the whole site redirects to an HTML notice (start.html), not an error.
    if (res.redirected && /\/start\.html/.test(res.url)) ctx.skip('openapi.kiwoom.com is in scheduled maintenance (redirects to start.html)');
    expect(res.status).toBe(200);
    const guide = ((await res.json()) as { resp_data: GuideApi[] }).resp_data;
    expect(guide.length).toBeGreaterThanOrEqual(375);
    const problems: string[] = [];
    for (const g of guide) {
      if (g.apiInfo.jobTpNm === '실시간시세') {
        if (!findRealtimeType(g.apiId)) problems.push(`realtime type ${g.apiId} missing`);
        continue;
      }
      const ep = findEndpoint(g.apiId);
      if (!ep) {
        problems.push(`${g.apiId} missing`);
        continue;
      }
      if (ep.path !== g.apiInfo.svcUri) problems.push(`${g.apiId} path ${ep.path} ≠ ${g.apiInfo.svcUri}`);
      if ((ep.transport === 'ws') !== (g.apiInfo.svcTransTp === 'WEBSOCKET')) problems.push(`${g.apiId} transport`);
      if (ep.rateLimit !== (g.apiInfo.cntrInfo ?? '').replace(/\s+/g, ' ').trim()) problems.push(`${g.apiId} rate limit ${ep.rateLimit} ≠ ${g.apiInfo.cntrInfo}`);
      const ins = g.apiTrIo.filter((t) => t.inptOutputTp === 'I' && t.headBodyTp === 'B' && depth(t.itemId) === 0).map((t) => `${bare(t.itemId)}${t.esntYn === 'Y' ? '*' : ''}`);
      const ours = ep.fields.map((f) => `${f.name}${f.required ? '*' : ''}`);
      if (ins.join() !== ours.join()) problems.push(`${g.apiId} fields ${ours.join()} ≠ ${ins.join()}`);
      const lists = g.apiTrIo.filter((t) => t.inptOutputTp === 'O' && t.headBodyTp === 'B' && t.itemType === 'R' && depth(t.itemId) === 0).map((t) => bare(t.itemId));
      if (lists.join() !== ep.lists.join()) problems.push(`${g.apiId} lists ${ep.lists.join()} ≠ ${lists.join()}`);
    }
    expect(problems).toEqual([]);
  });
});
