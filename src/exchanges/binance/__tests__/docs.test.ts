import * as fs from 'fs';
import * as path from 'path';
import { Command, type Option } from 'commander';
import { describe, expect, it } from 'vitest';
import { registerBinanceCommands } from '../commands';
import { CM_WS_METHODS, SPOT_WS_METHODS, UM_WS_METHODS } from '../wsapi';
import docs from './doc-params.json';

/**
 * Conformance against the official parameter lists. `doc-params.json` is extracted from Binance's official
 * connector (github.com/binance/binance-connector-js, generated from the OpenAPI specs behind
 * developers.binance.com): every REST endpoint (`METHOD /path` → params, `*` = mandatory) of Spot, USDⓈ-M,
 * COIN-M, Wallet and Sub-account, and every WebSocket API method of Spot, USDⓈ-M and COIN-M.
 */

type Group = 'spot' | 'futures' | 'coinm' | 'wallet' | 'subaccount';
const REST = docs.rest as Record<Group, Record<string, string[]>>;
const WS = docs.ws as Record<'spot' | 'futures' | 'coinm', Record<string, string[]>>;
/** `*name:A|B` → name (enum values after `:`). */
const pname = (x: string) => x.replace(/^\*/, '').split(':')[0];
const penum = (x: string) => (x.includes(':') ? x.split(':')[1].split('|') : undefined);
const FILES: Record<Group, string> = { spot: 'spot.ts', futures: 'futures.ts', coinm: 'coinm.ts', wallet: 'wallet.ts', subaccount: 'subaccount.ts' };

/** Documented endpoints deliberately not implemented (COVERAGE.md "Excluded"). */
const NOT_IMPLEMENTED = new Set(['wallet GET /sapi/v1/asset/ledger-transfer/cloud-mining/queryByPage']);

function annotated(file: string): string[] {
  const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf-8');
  const re = /\/\*\*\s*(?:\n\s*\*\s*)?(GET|POST|PUT|DELETE) (\/\S+)(?:(?!\*\/)[\s\S])*\*\/\n\s+(\w+)\(/g;
  return [...src.matchAll(re)].map((m) => `${m[1]} ${m[2]}`);
}

describe('binance: client methods ↔ documented endpoints', () => {
  for (const g of Object.keys(FILES) as Group[]) {
    it(`${g}: every documented endpoint has exactly one client method, and nothing undocumented`, () => {
      const mine = annotated(FILES[g]);
      const documented = Object.keys(REST[g]);
      const missing = documented.filter((e) => !mine.includes(e) && !NOT_IMPLEMENTED.has(`${g} ${e}`));
      const extra = mine.filter((e) => !documented.includes(e));
      const dup = mine.filter((e, i) => mine.indexOf(e) !== i);
      expect({ missing, extra, dup }).toEqual({ missing: [], extra: [], dup: [] });
    });
  }
});

/** Native params a command sets in `check`/positionals under another name (documented, just not a flag). */
const SET_BY_CHECK: Record<string, string[]> = {
  'futures account set-position-mode': ['dualSidePosition'],
  'coinm account set-position-mode': ['dualSidePosition'],
  'futures account set-multi-assets-mode': ['multiAssetsMargin'],
  'futures account set-fee-burn': ['feeBurn'],
  'futures order algo-create': ['algoType'],
  'coinm order algo-create': ['algoType'],
  'futures position margin': ['type'],
  'coinm position margin': ['type'],
  'wallet dust-transfer': ['asset'],
  'subaccount create': ['subAccountString'],
  // flattened to orderArgs[i].symbol/.quantity/.positionSide from --positions
  'subaccount move-position': ['orderArgs'],
  // docs: price mandatory, but `priceMatch` "can't be passed together with price" → the CLI requires one of the two
  'futures order modify': ['price'],
};
/** Enum values the markdown docs list but the OpenAPI enums lag behind on. */
const ENUM_EXTRA: Record<string, string[]> = {
  // spot enums.md "Symbol status": TRADING, END_OF_DAY, HALT, BREAK, CANCEL_ONLY
  symbolStatus: ['END_OF_DAY'],
};
/** Descriptions whose endpoint is a template (two documented endpoints chosen by an argument). */
const TEMPLATE_ENDPOINTS: Record<string, string[]> = {
  'wallet fast-withdraw': ['POST /sapi/v1/account/enableFastWithdrawSwitch', 'POST /sapi/v1/account/disableFastWithdrawSwitch'],
};

function leaves(cmd: Command, prefix: string[] = []): Array<{ path: string; cmd: Command }> {
  return cmd.commands.flatMap((c) => (c.commands.length ? leaves(c, [...prefix, c.name()]) : [{ path: [...prefix, c.name()].join(' '), cmd: c }]));
}

/** Endpoints named in a description: `(GET /a/b; --v2 → /a/v2/b)` → ['GET /a/b', 'GET /a/v2/b']. */
function endpointsOf(desc: string): string[] {
  const m = /(GET|POST|PUT|DELETE) (\/[\w/.-]+)/.exec(desc);
  if (!m) return [];
  const paths = [...desc.matchAll(/(?:^|[\s(→])(\/(?:api|sapi|fapi|dapi|futures)\/[\w/.-]*\w)/g)].map((x) => x[1]);
  return [...new Set([m[2], ...paths])].map((p) => `${m[1]} ${p}`);
}

describe('binance: CLI flags ↔ documented params', () => {
  const root = new Command('x');
  registerBinanceCommands(root);
  const mine = leaves(root).filter((l) => (Object.keys(FILES) as string[]).includes(l.path.split(' ')[0]));

  it('every command maps only to documented params and covers the mandatory ones', () => {
    const problems: string[] = [];
    let checked = 0;
    let enumChecked = 0;
    for (const { path: p, cmd } of mine) {
      const group = p.split(' ')[0] as Group;
      const eps = TEMPLATE_ENDPOINTS[p] ?? endpointsOf(cmd.description());
      if (eps.length === 0) continue;
      const lists = eps.map((e) => REST[group][e]);
      if (lists.some((l) => !l)) {
        problems.push(`${p}: endpoint not in the docs: ${eps.filter((_, i) => !lists[i]).join(', ')}`);
        continue;
      }
      checked++;
      const documented = new Set(lists.flat().map(pname));
      const required = lists[0].filter((x) => x.startsWith('*')).map(pname);
      const enums = new Map(lists.flat().filter((x) => penum(x)).map((x) => [pname(x), penum(x)!]));
      // `--extra <json>` merges arbitrary native params by design; `_x` names are CLI-only switches.
      const opts = (cmd.options as Array<Option & { nativeParam?: string; nativeChoices?: readonly string[] }>).filter((o) => o.nativeParam && !o.nativeParam.startsWith('_') && o.long !== '--extra');
      for (const o of opts) {
        if (o.nativeParam !== 'recvWindow' && !documented.has(o.nativeParam!)) problems.push(`${p}: --${o.long?.slice(2)} → ${o.nativeParam} is not documented for ${eps.join(' / ')}`);
        const allowed = enums.get(o.nativeParam!)?.concat(ENUM_EXTRA[o.nativeParam!] ?? []);
        if (allowed && o.nativeChoices) {
          const bad = o.nativeChoices.filter((c) => !allowed.includes(c));
          if (bad.length) problems.push(`${p}: --${o.long?.slice(2)} accepts ${bad.join(', ')} — documented values: ${allowed.join(', ')}`);
          enumChecked++;
        }
      }
      const covered = new Set([
        ...opts.filter((o) => o.mandatory || o.defaultValue !== undefined).map((o) => o.nativeParam!),
        ...cmd.registeredArguments.map((a) => a.name()),
        ...(SET_BY_CHECK[p] ?? []),
      ]);
      // "one of" pairs the docs mark mandatory but the CLI checks in code
      const missing = required.filter((r) => !covered.has(r));
      if (missing.length) problems.push(`${p}: mandatory ${missing.join(', ')} not a required flag/positional`);
    }
    expect(problems).toEqual([]);
    expect(checked).toBeGreaterThan(250);
    expect(enumChecked).toBeGreaterThan(100);
  });
});

describe('binance: WebSocket API method tables ↔ docs', () => {
  const SESSION = ['session.logon', 'session.status', 'session.logout'];
  it('spot: every documented method, nothing else', () => {
    expect(Object.keys(SPOT_WS_METHODS).sort()).toEqual(Object.keys(WS.spot).sort());
  });
  it('USDⓈ-M and COIN-M: documented methods + session.* (WebSocket API "General Info" pages)', () => {
    expect(Object.keys(UM_WS_METHODS).sort()).toEqual([...Object.keys(WS.futures), ...SESSION].sort());
    expect(Object.keys(CM_WS_METHODS).sort()).toEqual([...Object.keys(WS.coinm), ...SESSION].sort());
  });
  it('signed methods are exactly those whose docs list recvWindow / TRADE / USER_DATA', () => {
    // A doc method with `recvWindow` is SIGNED (timing security). The reverse: spot session.logon too.
    for (const [prod, table] of [['spot', SPOT_WS_METHODS], ['futures', UM_WS_METHODS], ['coinm', CM_WS_METHODS]] as const) {
      for (const [m, params] of Object.entries(WS[prod])) {
        if (params.some((x) => x.replace('*', '') === 'recvWindow')) expect(`${prod} ${m} ${table[m].security}`).toBe(`${prod} ${m} SIGNED`);
      }
    }
  });
});

describe('binance: typed client params ↔ documented params', () => {
  /** Documented-mandatory params a method types as optional, with the reason. */
  const OPTIONAL_OK: Record<string, string[]> = {
    // priceMatch replaces price (docs: "Can't be passed together with price")
    'futures.ts modifyOrder': ['price'],
  };
  /** Params a method requires although the docs mark them optional, with the reason. */
  const REQUIRED_OK: Record<string, string[]> = {
    // docs: "After CM migration, this parameter becomes mandatory" (migration effective 2026-06-30)
    'coinm.ts modifyOrder': ['quantity'],
  };

  it('every typed method uses exactly the documented param names and mandatory set', async () => {
    const ts = await import('typescript');
    const files = Object.values(FILES).map((f) => path.join(__dirname, '..', f));
    const program = ts.createProgram(files, { strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true, skipLibCheck: true, noEmit: true });
    const checker = program.getTypeChecker();
    const problems: string[] = [];
    let checked = 0;
    for (const [group, file] of Object.entries(FILES) as Array<[Group, string]>) {
      const sf = program.getSourceFile(path.join(__dirname, '..', file))!;
      const text = sf.getFullText();
      sf.forEachChild((node) => {
        if (!ts.isClassDeclaration(node)) return;
        for (const m of node.members) {
          if (!ts.isMethodDeclaration(m)) continue;
          const doc = /\/\*\*\s*(?:\n\s*\*\s*)?(GET|POST|PUT|DELETE) (\/\S+)/.exec(text.slice(m.getFullStart(), m.getStart(sf)));
          if (!doc) continue;
          const fn = m.name.getText(sf);
          const list = REST[group][`${doc[1]} ${doc[2]}`];
          if (!list) continue; // reported by the endpoint test
          checked++;
          const props = new Map<string, boolean>();
          if (m.parameters[0]) {
            for (const s of checker.getPropertiesOfType(checker.getTypeAtLocation(m.parameters[0]))) props.set(s.name, !(s.flags & ts.SymbolFlags.Optional));
          }
          const documented = new Set(list.map(pname));
          const docReq = list.filter((x) => x.startsWith('*')).map(pname);
          const key = `${file} ${fn}`;
          for (const [name, req] of props) {
            if (name !== 'recvWindow' && !documented.has(name)) problems.push(`${key}: ${name} not documented`);
            if (req && !docReq.includes(name) && !(REQUIRED_OK[key] ?? []).includes(name)) problems.push(`${key}: ${name} required but optional in the docs`);
          }
          for (const d of documented) if (d !== 'recvWindow' && !props.has(d)) problems.push(`${key}: documented ${d} missing from the type`);
          for (const d of docReq) if (props.has(d) && !props.get(d) && !(OPTIONAL_OK[key] ?? []).includes(d)) problems.push(`${key}: ${d} is mandatory in the docs`);
        }
      });
    }
    expect(problems).toEqual([]);
    expect(checked).toBeGreaterThan(300);
  }, 60_000);
});

describe('binance: typed WebSocket API methods ↔ documented params', () => {
  it('every typed WS method uses exactly the documented param names', async () => {
    const ts = await import('typescript');
    const file = path.join(__dirname, '..', 'wsapi.ts');
    const program = ts.createProgram([file], { strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true, skipLibCheck: true, noEmit: true });
    const checker = program.getTypeChecker();
    const sf = program.getSourceFile(file)!;
    const text = sf.getFullText();
    const productOf: Record<string, 'spot' | 'futures' | 'coinm'> = { BinanceSpotWsApi: 'spot', BinanceFuturesWsApi: 'futures', BinanceCoinmWsApi: 'coinm' };
    const problems: string[] = [];
    let checked = 0;
    sf.forEachChild((node) => {
      if (!ts.isClassDeclaration(node) || !node.name || !productOf[node.name.text]) return;
      const prod = productOf[node.name.text];
      for (const m of node.members) {
        if (!ts.isMethodDeclaration(m)) continue;
        const doc = /\/\*\*\s*([\w./]+) —?/.exec(text.slice(m.getFullStart(), m.getStart(sf)));
        const list = doc && WS[prod][doc[1]];
        if (!list) continue;
        checked++;
        const props = new Set<string>();
        if (m.parameters[0]) for (const s of checker.getPropertiesOfType(checker.getTypeAtLocation(m.parameters[0]))) props.add(s.name);
        const documented = new Set(list.map(pname));
        for (const p of props) if (p !== 'recvWindow' && !documented.has(p)) problems.push(`${prod} ${doc![1]}: ${p} not documented`);
        for (const d of documented) if (d !== 'recvWindow' && !props.has(d)) problems.push(`${prod} ${doc![1]}: documented ${d} missing`);
      }
    });
    expect(problems).toEqual([]);
    expect(checked).toBe(Object.keys(WS.spot).length + Object.keys(WS.futures).length + Object.keys(WS.coinm).length - 3); // session.* live on the base class
  }, 60_000);
});
