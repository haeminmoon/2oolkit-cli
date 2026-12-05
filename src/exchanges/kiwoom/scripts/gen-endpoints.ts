/**
 * Regenerates the Kiwoom TR table from the official API guide.
 *
 *   curl -sX POST https://openapi.kiwoom.com/guide/getApiInfoListAjax -o /tmp/kiwoom-guide.json
 *   git clone --depth 1 https://github.com/Kiwoom-Securities/Kiwoom-REST-API /tmp/kiwoom-rest-api
 *   npx tsx src/exchanges/kiwoom/scripts/gen-endpoints.ts /tmp/kiwoom-guide.json /tmp/kiwoom-rest-api
 *
 * Inputs
 *   guide JSON   the "JSON 다운로드" export of https://openapi.kiwoom.com/guide/apiguide (getApiInfoListAjax):
 *                every published TR with URL, transport, 호출 한도, request/response fields. Source of truth.
 *   repo         Kiwoom's own SDK repo. Used for (a) the official English example function names
 *                (examples/**\/*.py → method names) and (b) TRs the repo's spec still lists but the guide
 *                no longer publishes (kept, flagged `deprecated`), and the realtime FIDs of the condition push.
 * Outputs (next to this folder): endpoints.data.ts, api.generated.ts
 *
 * Dev-time tool only: not imported by the client or the CLI.
 */
import * as fs from 'fs';
import * as path from 'path';

/** TRs that change state. Everything else is a query (incl. the 예약/소수점 inquiry TRs under 주문). */
const WRITE_IDS = new Set([
  'au10002', // 접근토큰폐기
  'kt10000', 'kt10001', 'kt10002', 'kt10003', // 주식 매수/매도/정정/취소
  'kt10006', 'kt10007', 'kt10008', 'kt10009', // 신용 매수/매도/정정/취소
  'kt50000', 'kt50001', 'kt50002', 'kt50003', // 금현물 매수/매도/정정/취소
  'kt03311', 'kt03312', 'kt03313', 'kt03315', 'kt03316', 'kt03320', 'kt03321', // 예약주문 등록/취소/정정
  'kt14401', 'kt14402', 'kt14403', // 소수점 매수/매도/취소
  'ust20000', 'ust20001', 'ust20002', 'ust20003', // 미국주식 매수/매도/정정/취소
  'ust21200', 'ust21201', 'ust21203', // 미국주식 예약 매수/매도/취소
  'ust31302', // 환전 신청
]);

/** Realtime feeds that are pushed for the token's account regardless of `item`. */
const ACCOUNT_LEVEL_TYPES = new Set(['00', '04', 'F4', 'F5']);

/** Method names for TRs that have no example file in the official repo yet (named in the repo's style). */
const EXTRA_FN: Record<string, string> = {
  ka00190: 'getDomesticBlockTradeTop',
  ka00196: 'getDomesticTradeValueBandRatio',
  ka04196: 'getDomesticTopReturnCustomerTradeDetail',
  ka06550: 'getDomesticInfostockSectorStocks',
  ka10103: 'getDomesticStockMemo',
  ka10106: 'listDomesticInfostockThemes',
  ka10107: 'getDomesticInfostockThemeStocks',
  ka11079: 'getDomesticStockRegularTickChart',
  ka11080: 'getDomesticStockRegularMinuteChart',
  ka11081: 'getDomesticStockRegularDailyChart',
  ka11082: 'getDomesticStockRegularWeeklyChart',
  ka11083: 'getDomesticStockRegularMonthlyChart',
  ka11094: 'getDomesticStockRegularYearlyChart',
  ka11310: 'getDomesticAfterMarketChangeRateTop',
  ka11370: 'getDomesticKrxNxtDisparityRank',
  ka14640: 'listDomesticFractionalStocks',
  kt03311: 'reserveDomesticStockBuy',
  kt03312: 'reserveDomesticStockSell',
  kt03313: 'cancelDomesticReservedOrder',
  kt03315: 'reserveDomesticCreditBuy',
  kt03316: 'reserveDomesticCreditSell',
  kt03317: 'getDomesticReservedOrdersByDate',
  kt03318: 'getDomesticReservedOrderHistory',
  kt03320: 'modifyDomesticReservedOrderPrice',
  kt03321: 'modifyDomesticReservedOrderEndDate',
  kt14401: 'buyDomesticFractionalStock',
  kt14402: 'sellDomesticFractionalStock',
  kt14403: 'cancelDomesticFractionalOrder',
  kt14404: 'getDomesticFractionalFills',
  kt14405: 'getDomesticFractionalUnfilledOrders',
  kt14406: 'getDomesticFractionalOrderableAmount',
  kt14407: 'getDomesticFractionalBalance',
  kt14430: 'getDomesticFractionalConversionHistory',
  kt14641: 'checkDomesticFractionalEligibility',
  usa10103: 'getOverseasStockMemo',
  ust21200: 'reserveOverseasStockBuy',
  ust21201: 'reserveOverseasStockSell',
  ust21203: 'cancelOverseasReservedOrder',
  ust21204: 'getOverseasReservedOrdersByDate',
  ust21205: 'getOverseasReservedOrderHistory',
};

const CATEGORY: Record<string, string> = {
  접근토큰발급: 'auth',
  접근토큰폐기: 'auth',
  계좌: 'account',
  종목정보: 'stock-info',
  관심종목: 'watchlist',
  시세: 'market',
  '기관/외국인': 'institution',
  업종: 'sector',
  공매도: 'short-sale',
  순위정보: 'ranking',
  ELW: 'elw',
  차트: 'chart',
  대차거래: 'lending',
  조건검색: 'condition',
  ETF: 'etf',
  테마: 'theme',
  주문: 'order',
  신용주문: 'credit-order',
  소수점: 'fractional',
  투자정보: 'research',
  환전: 'fx',
  실시간시세: 'realtime',
};

/** Condition-search realtime push FIDs (ka10173 `02`, usa20290 `S2`), from the documented examples. */
const CONDITION_PUSH_FIELDS: Record<string, string> = {
  '841': '일련번호(조건식)',
  '9001': '종목코드',
  '843': '삽입삭제 구분 (I:편입, D:이탈)',
  '20': '체결시간',
  '907': '매도/수 구분',
};

// ─── input shapes ──────────────────────────────────────────────────────

interface GuideItem {
  itemId: string;
  itemNm: string;
  itemDc: string | null;
  itemType: string; // F field, R repeated (array)
  fldDataType: string; // S string, C JSON value, A '|'-joined codes, M map
  inptOutputTp: string; // I request, O response
  headBodyTp: string; // H header, B body
  esntYn: string; // Y required
  lngt: string | null;
  sampData?: string | null;
}
interface GuideApi {
  apiId: string;
  apiInfo: {
    apiId: string;
    apiNm: string;
    apiDc: string | null;
    svcUri: string;
    svcTransTp: string; // REST | WEBSOCKET
    jobMethod: string;
    cntrInfo: string | null;
    grpCodeNm: string;
    jobTpNm: string;
    jobTpCode: string;
  };
  apiTrIo: GuideItem[];
}

interface SpecField {
  element: string;
  depth: number;
  한글명: string;
  type: string;
  required: string;
  length: string;
  description: string;
}
interface SpecApi {
  meta: Record<string, string>;
  request: { header: SpecField[]; body: SpecField[] };
  response: { header: SpecField[]; body: SpecField[] };
}

/** One request field as emitted into endpoints.data.ts. */
interface OutField {
  name: string;
  label: string;
  required: boolean;
  description: string;
  length: string;
  kind?: 'list' | 'json';
  children?: OutField[];
}

function main(): void {
  const [guideFile, repo] = process.argv.slice(2);
  if (!guideFile || !repo) {
    console.error('usage: gen-endpoints.ts <guide JSON (getApiInfoListAjax)> <Kiwoom-REST-API checkout>');
    process.exit(1);
  }
  const raw = JSON.parse(fs.readFileSync(guideFile, 'utf-8')) as { resp_data?: GuideApi[] } | GuideApi[];
  const guide = Array.isArray(raw) ? raw : (raw.resp_data ?? []);
  if (!guide.length) throw new Error('guide JSON has no APIs');
  const spec = JSON.parse(fs.readFileSync(path.join(repo, 'kiwoom/_data/kiwoom_api_spec.json'), 'utf-8')) as { apis: Record<string, SpecApi> };
  const specById = new Map(Object.values(spec.apis).map((a) => [a.meta['API ID'].trim(), a]));
  const fnNames = readFunctionNames(path.join(repo, 'examples'));

  const endpoints: string[] = [];
  const realtime: string[] = [];
  const requestTypes: string[] = [];
  const methods: string[] = [];
  const usedFn = new Set<string>();

  interface Row {
    id: string;
    name: string;
    major: string;
    sub: string;
    path: string;
    transport: 'rest' | 'ws';
    rateLimit: string;
    summary: string;
    fields: OutField[];
    lists: string[];
    realtimeFids?: Record<string, string>;
    realtimeItem?: string;
    trnm?: string;
    deprecated?: string;
  }

  const rows: Row[] = guide.map((g) => {
    const info = g.apiInfo;
    const id = g.apiId.trim();
    const ins = g.apiTrIo.filter((t) => t.inptOutputTp === 'I' && t.headBodyTp === 'B');
    const outs = g.apiTrIo.filter((t) => t.inptOutputTp === 'O' && t.headBodyTp === 'B');
    const ws = info.svcTransTp === 'WEBSOCKET';
    const row: Row = {
      id,
      name: clean(info.apiNm),
      major: clean(info.grpCodeNm),
      sub: clean(info.jobTpNm),
      path: info.svcUri.trim(),
      transport: ws ? 'ws' : 'rest',
      rateLimit: clean(info.cntrInfo ?? ''),
      summary: clean(info.apiDc ?? '').slice(0, 300),
      fields: guideFields(ins),
      lists: outs.filter((t) => t.itemType === 'R' && depthOf(t.itemId) === 0).map((t) => bare(t.itemId)),
    };
    if (ws && row.sub === '실시간시세') {
      row.realtimeFids = {};
      let inValues = false;
      for (const t of outs) {
        const d = depthOf(t.itemId);
        if (d === 1 && bare(t.itemId) === 'values') {
          inValues = true;
          continue;
        }
        if (inValues && d === 2) row.realtimeFids[bare(t.itemId)] = clean(t.itemNm);
        else if (inValues && d < 2) inValues = false;
      }
      row.realtimeItem = clean(ins.find((t) => bare(t.itemId) === 'item')?.itemDc ?? '');
    } else if (ws) {
      const trnm = ins.find((t) => bare(t.itemId) === 'trnm');
      row.trnm = /G?CNSR[A-Z]+/.exec(`${trnm?.itemDc ?? ''} ${trnm?.sampData ?? ''}`)?.[0];
      if (!row.trnm) throw new Error(`no trnm for ws TR ${id}`);
    }
    return row;
  });

  // TRs the repo's spec still lists but the guide no longer publishes.
  const inGuide = new Set(rows.map((r) => r.id));
  for (const [id, api] of specById) {
    if (inGuide.has(id)) continue;
    const m = api.meta;
    const [major, sub] = m['메뉴 위치'].split('>').map((s) => s.trim());
    rows.push({
      id,
      name: clean(m['API 명']),
      major,
      sub,
      path: m.URL.trim(),
      transport: 'rest',
      rateLimit: '',
      summary: '',
      fields: api.request.body
        .filter((f) => f.depth === 0)
        .map((f) => ({ name: f.element.trim(), label: clean(f['한글명']), required: f.required === 'Y', description: clean(f.description), length: clean(f.length) })),
      lists: api.response.body.filter((f) => f.depth === 0 && f.type === 'LIST').map((f) => f.element),
      deprecated: 'not published in the openapi.kiwoom.com guide (only in the Kiwoom-REST-API spec file) — may be retired',
    });
  }

  rows.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));

  for (const r of rows) {
    const market = r.major.startsWith('OAuth') ? 'auth' : r.major === '국내주식' ? 'domestic' : r.major === '미국주식' ? 'us' : '';
    if (!market) throw new Error(`unknown market for ${r.id}: ${r.major}`);
    const category = CATEGORY[r.sub];
    if (!category) throw new Error(`unknown category for ${r.id}: ${r.sub}`);
    const official = fnNames.get(r.id) ?? EXTRA_FN[r.id];
    if (!official) throw new Error(`no method name for ${r.id} — add it to EXTRA_FN`);
    let fn = camel(official);

    if (category === 'realtime') {
      realtime.push(
        `  {\n    type: ${q(r.id)}, name: ${q(r.name)}, fn: ${q(fn)}, market: ${q(market)}, path: ${q(r.path)},\n` +
          `    item: ${q(r.realtimeItem ?? '')}, accountLevel: ${ACCOUNT_LEVEL_TYPES.has(r.id)},\n` +
          `    summary: ${q(r.summary)},\n    fields: ${fidObject(r.realtimeFids ?? {})},\n  },`,
      );
      continue;
    }

    if (usedFn.has(fn)) fn = `${fn}${r.id[0].toUpperCase()}${r.id.slice(1)}`;
    usedFn.add(fn);
    const write = WRITE_IDS.has(r.id);
    endpoints.push(
      `  {\n    id: ${q(r.id)}, fn: ${q(fn)}, name: ${q(r.name)}, menu: ${q(`${r.major} > ${r.sub}`)},\n` +
        `    market: ${q(market)}, category: ${q(category)}, path: ${q(r.path)}, write: ${write}, transport: ${q(r.transport)},` +
        (r.trnm ? ` trnm: ${q(r.trnm)},` : '') +
        `\n    rateLimit: ${q(r.rateLimit)},` +
        (r.deprecated ? `\n    deprecated: ${q(r.deprecated)},` : '') +
        `\n    summary: ${q(r.summary)},\n    lists: [${r.lists.map(q).join(', ')}],\n` +
        `    fields: [${r.fields.length ? '\n' + r.fields.map((f) => `      ${fieldCall(f, '      ')},`).join('\n') + '\n    ' : ''}],\n  },`,
    );

    if (market === 'auth') continue; // issueToken()/revokeToken() are hand-written
    const typeFields = r.fields.filter((f) => !(r.transport === 'ws' && f.name === 'trnm'));
    const required = typeFields.some((f) => f.required);
    requestTypes.push(
      `  /** ${r.name} — ${r.major} > ${r.sub}${r.deprecated ? ' (not in the current guide)' : ''} */\n  ${r.id}: {${typeFields.length ? '\n' : ''}` +
        typeFields.map((f) => `    /** ${doc(f)} */\n    ${prop(f.name)}${f.required ? '' : '?'}: ${tsType(f)};\n`).join('') +
        `${typeFields.length ? '  ' : ''}};`,
    );
    methods.push(
      `  /** ${r.id} ${r.name} (${r.major} > ${r.sub})${write ? ' — WRITE' : ''}${r.transport === 'ws' ? ' — over WebSocket' : ''}${r.deprecated ? ' — not in the current guide' : ''} */\n` +
        `  ${fn}(params: KiwoomRequestMap[${q(r.id)}]${required ? '' : ' = {}'}, opts?: KiwoomCallOptions): Promise<KiwoomPayload> {\n` +
        `    return this.call(${q(r.id)}, params, opts);\n  }`,
    );
  }

  // Condition-search pushes: `02` (domestic, after ka10173) and `S2` (US, after usa20290).
  const wsPath = rows.find((r) => r.id === 'ka10173')?.path ?? '/api/websocket';
  realtime.push(
    `  {\n    type: '02', name: '조건검색', fn: 'requestDomesticRealtimeConditionSearch', market: 'domestic', path: ${q(wsPath)},\n` +
      `    item: ${q('pushed for a condition registered with ka10173 (CNSRREQ search_type 1)')}, accountLevel: false,\n` +
      `    summary: ${q('조건검색 실시간 편입/이탈 (843: I=편입, D=이탈) — documented in the ka10173 example')},\n    fields: ${fidObject(CONDITION_PUSH_FIELDS)},\n  },`,
    `  {\n    type: 'S2', name: '조건검색', fn: 'requestOverseasRealtimeConditionSearch', market: 'us', path: ${q(wsPath)},\n` +
      `    item: ${q('pushed for a condition registered with usa20290 (GCNSRREQ search_type 1)')}, accountLevel: false,\n` +
      `    summary: ${q('미국주식 조건검색 실시간 편입/이탈 (843: I=편입, D=이탈; stexTp on the entry) — documented in the usa20290 example')},\n    fields: ${fidObject(CONDITION_PUSH_FIELDS)},\n  },`,
  );

  const header =
    `// AUTO-GENERATED by scripts/gen-endpoints.ts from the official Kiwoom API guide — do not edit by hand.\n` +
    `// Source: https://openapi.kiwoom.com/guide/apiguide (JSON export) + github.com/Kiwoom-Securities/Kiwoom-REST-API (method names)\n`;

  const data =
    header +
    `import type { KiwoomEndpoint, KiwoomField, KiwoomRealtimeTypeSpec } from './endpoints';\n\n` +
    `const f = (name: string, label: string, required: boolean, description = '', length = '', extra?: Pick<KiwoomField, 'kind' | 'children'>): KiwoomField => ({\n` +
    `  name,\n  label,\n  required,\n  description,\n  ...(length ? { length } : {}),\n  ...extra,\n});\n\n` +
    `export const SPEC_INFO = {\n  source: 'https://openapi.kiwoom.com/guide/apiguide',\n  generatedAt: ${q(new Date().toISOString().slice(0, 10))},\n` +
    `  endpoints: ${endpoints.length},\n  realtimeTypes: ${realtime.length},\n} as const;\n\n` +
    `export const ENDPOINT_ROWS: KiwoomEndpoint[] = [\n${endpoints.join('\n')}\n];\n\n` +
    `export const REALTIME_ROWS: KiwoomRealtimeTypeSpec[] = [\n${realtime.join('\n')}\n];\n`;

  const api =
    header +
    `import type { KiwoomCallOptions, KiwoomPayload } from './types';\n\n` +
    `/** Native request body per api-id (field names exactly as documented; scalar values are strings). */\n` +
    `export interface KiwoomRequestMap {\n${requestTypes.join('\n')}\n}\n\n` +
    `export type KiwoomApiId = keyof KiwoomRequestMap;\n\n` +
    `/**\n * One method per documented TR, named after Kiwoom's official example function. Each takes the native\n` +
    ` * request body and returns the response payload (envelope checked, fields untouched).\n */\n` +
    `export abstract class KiwoomApiMethods {\n` +
    `  /** Execute any TR by api-id. */\n` +
    `  abstract call(apiId: string, params?: object, opts?: KiwoomCallOptions): Promise<KiwoomPayload>;\n\n` +
    `${methods.join('\n\n')}\n}\n`;

  const outDir = path.resolve(__dirname, '..');
  fs.writeFileSync(path.join(outDir, 'endpoints.data.ts'), data);
  fs.writeFileSync(path.join(outDir, 'api.generated.ts'), api);
  console.log(`wrote ${endpoints.length} endpoints, ${realtime.length} realtime types, ${methods.length} methods`);
}

/** Guide request rows → fields; `- name` rows nest under the preceding R (array) row. */
function guideFields(items: GuideItem[]): OutField[] {
  const out: OutField[] = [];
  let parent: OutField | undefined;
  for (const t of items) {
    const d = depthOf(t.itemId);
    const field: OutField = {
      name: bare(t.itemId),
      label: clean(t.itemNm),
      required: t.esntYn === 'Y',
      description: clean(t.itemDc ?? ''),
      length: clean(t.lngt ?? ''),
    };
    if (t.itemType === 'R') field.kind = 'list';
    else if (t.fldDataType === 'C') field.kind = 'json';
    if (d === 0) {
      out.push(field);
      parent = field.kind === 'list' ? field : undefined;
    } else if (parent) {
      (parent.children ??= []).push(field);
    } else {
      throw new Error(`nested field ${t.itemId} without a list parent`);
    }
  }
  return out;
}

/** api_id → official example function name (async realtime variant preferred, suffix dropped). */
function readFunctionNames(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const files = (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.py')).sort();
  for (const rel of files) {
    const head = fs.readFileSync(path.join(dir, rel), 'utf-8').slice(0, 600);
    const id = /^# api_id: *(\S+)/m.exec(head)?.[1];
    if (!id) continue;
    const name = path.basename(rel, '.py').replace(/_(async|pubsub)$/, '');
    if (!out.has(id) || rel.endsWith('_async.py')) out.set(id, name);
  }
  return out;
}

function rank(r: { major: string }): number {
  return r.major.startsWith('OAuth') ? 0 : r.major.startsWith('국내') ? 1 : 2;
}

function depthOf(itemId: string): number {
  return (/^((?:-\s*)*)/.exec(itemId)?.[1] ?? '').split('-').length - 1;
}

function bare(itemId: string): string {
  return itemId.replace(/^(?:-\s*)+/, '').trim();
}

function fieldCall(f: OutField, indent: string): string {
  const args = [q(f.name), q(f.label), String(f.required)];
  const extra = f.kind
    ? `{ kind: ${q(f.kind)}${f.children?.length ? `, children: [\n${f.children.map((c) => `${indent}  ${fieldCall(c, indent + '  ')},`).join('\n')}\n${indent}]` : ''} }`
    : '';
  if (f.description || f.length || extra) args.push(q(f.description));
  if (f.length || extra) args.push(q(f.length));
  if (extra) args.push(extra);
  return `f(${args.join(', ')})`;
}

function tsType(f: OutField): string {
  if (f.kind === 'list') {
    const inner = (f.children ?? []).map((c) => `${prop(c.name)}${c.required ? '' : '?'}: string`).join('; ');
    return `Array<{ ${inner} }>`;
  }
  if (f.kind === 'json') return 'string | Array<Record<string, string>>';
  return 'string';
}

function fidObject(fields: Record<string, string>): string {
  return `{ ${Object.entries(fields)
    .map(([k, v]) => `${q(k)}: ${q(v)}`)
    .join(', ')} }`;
}

function doc(f: OutField): string {
  const text = f.description ? `${f.label} — ${f.description}` : f.label;
  return (text.length > 160 ? text.slice(0, 157) + '…' : text).replace(/\*\//g, '* /');
}

function prop(name: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : q(name);
}

function camel(snake: string): string {
  if (!snake.includes('_')) return snake;
  return snake.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
}

function clean(s: string | undefined | null): string {
  return (s ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&middot;/g, '·')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function q(s: string): string {
  return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

main();
