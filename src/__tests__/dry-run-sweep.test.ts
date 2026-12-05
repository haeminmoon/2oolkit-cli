/**
 * Dry-run sweep: runs EVERY write command of EVERY exchange without --yes and checks that nothing
 * state-changing leaves the process.
 *
 *   npx vitest run src/__tests__/dry-run-sweep.test.ts           # offline: every request answered locally
 *   LIVE=1 npx vitest run src/__tests__/dry-run-sweep.test.ts    # unauthenticated public reads go to the real API,
 *                                                                # and every write command must reach its preview
 *   SWEEP_ONLY=okx,bybit SWEEP_REPORT=/path/report.json …        # subset / full JSON report
 *
 * Per-exchange argv, canned private reads and skips: `src/exchanges/<id>/__tests__/dry-run.fixture.ts`
 * (see `dry-run-types.ts`).
 *
 * Every request is intercepted. Credentials are throwaway values set only for this process, so even a
 * request that slipped through could not be accepted by an exchange — but none is let through: anything
 * that is not an unauthenticated read is answered locally.
 *
 * Per command the outcome is
 *   REACHED       the dry-run preview was printed and only reads happened  → pass
 *   VIOLATION     a non-read request or a WebSocket message was sent        → fail
 *   INCONCLUSIVE  the command stopped before the preview (bad generated args, needed a private read, …)
 * The sweep also fails if any command prints a secret credential value (preview, result or error). Each
 * throwaway secret is unique and long enough to be found verbatim (hex also matched without 0x / any case).
 * The report (every command, argv, requests) is written to $SWEEP_REPORT or os.tmpdir()/dry-run-sweep.json.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Command, type Argument, type Option } from 'commander';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ExchangeModule } from '../core/types';
import type { DryRunFixture } from './dry-run-types';
import { EXCHANGES } from '../exchanges/registry';
import { generateLighterApiKey } from '../exchanges/lighter';

// ─── WebSocket: never connects; records constructions and sends ──────────────────────────
const wsLog: Array<{ url: string; sent: string[] }> = [];
vi.mock('ws', async () => {
  const { EventEmitter } = await import('events');
  class FakeWs extends EventEmitter {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    onopen: unknown = null;
    onerror: ((e: unknown) => void) | null = null;
    onclose: ((e: unknown) => void) | null = null;
    onmessage: unknown = null;
    private entry: { url: string; sent: string[] };
    constructor(url: string) {
      super();
      this.entry = { url: String(url), sent: [] };
      (globalThis as any).__sweepWs?.push(this.entry);
      setTimeout(() => {
        this.readyState = 3;
        const err = new Error('dry-run sweep: WebSocket blocked');
        if (this.listenerCount('error')) this.emit('error', err);
        this.onerror?.({ error: err, message: err.message });
        this.emit('close', 1006, Buffer.from('blocked'));
        this.onclose?.({ code: 1006, reason: 'blocked' });
      }, 0);
    }
    send(data: unknown) {
      this.entry.sent.push(String(data));
    }
    ping() {}
    pong() {}
    terminate() {}
    close() {}
    addEventListener(ev: string, fn: (...a: unknown[]) => void) {
      this.on(ev, fn);
    }
    removeEventListener(ev: string, fn: (...a: unknown[]) => void) {
      this.off(ev, fn);
    }
  }
  return { default: FakeWs, WebSocket: FakeWs, WebSocketServer: class {} };
});

const LIVE = !!process.env.LIVE;
const ONLY = process.env.SWEEP_ONLY?.split(',').filter(Boolean);

// ─── Throwaway credentials (generated here, never real) ──────────────────────────────────
const seed = (b: number) => new Uint8Array(32).fill(b);
const backpackKp = nacl.sign.keyPair.fromSeed(seed(7));
const pacificaKp = nacl.sign.keyPair.fromSeed(seed(9));
const EVM_ADDR = '0x' + '1'.repeat(40);

interface Profile {
  symbol: string;
  asset: string;
  address: string;
  env: Record<string, string>;
}

function profiles(lighterKey: string): Record<string, Profile> {
  return {
    hyperliquid: { symbol: 'BTC', asset: 'USDC', address: EVM_ADDR, env: { HYPERLIQUID_WALLET_PRIVATE_KEY: '0x' + '44'.repeat(32) } },
    lighter: {
      symbol: 'ETH',
      asset: 'USDC',
      address: EVM_ADDR,
      env: { LIGHTER_API_PRIVATE_KEY: lighterKey, LIGHTER_ACCOUNT_INDEX: '1', LIGHTER_API_KEY_INDEX: '4', LIGHTER_ETH_PRIVATE_KEY: '0x' + '55'.repeat(32) },
    },
    grvt: { symbol: 'BTC_USDT_Perp', asset: 'USDT', address: EVM_ADDR, env: { GRVT_API_KEY: 'sweepcanary-grvt-apikey-01', GRVT_SECRET_KEY: '0x' + '33'.repeat(32), GRVT_SUB_ACCOUNT_ID: '1234567890' } },
    pacifica: {
      symbol: 'BTC',
      asset: 'USDC',
      address: bs58.encode(pacificaKp.publicKey),
      env: { PACIFICA_WALLET_PRIVATE_KEY: bs58.encode(pacificaKp.secretKey) },
    },
    backpack: {
      symbol: 'SOL_USDC',
      asset: 'USDC',
      address: EVM_ADDR,
      env: { BACKPACK_API_KEY: Buffer.from(backpackKp.publicKey).toString('base64'), BACKPACK_SECRET_KEY: Buffer.from(seed(7)).toString('base64') },
    },
    flipster: { symbol: 'BTCUSDT.PERP', asset: 'USDT', address: EVM_ADDR, env: { FLIPSTER_API_KEY: '3|sweepcanary-flipster-apikey-01', FLIPSTER_SECRET_KEY: 'sweepcanary-flipster-secret-01' } },
    qfex: { symbol: 'AAPL-USD', asset: 'USDC', address: EVM_ADDR, env: { QFEX_API_KEY: 'qfex_pub_sweepcanary01', QFEX_SECRET_KEY: 'sweepcanary-qfex-secret-01' } },
    arcus: {
      symbol: 'BTC-USD',
      asset: 'USDC',
      address: EVM_ADDR,
      env: { ARCUS_SECRET_KEY: '11'.repeat(32), ARCUS_WALLET_PRIVATE_KEY: '0x' + '22'.repeat(32), ARCUS_ACCOUNT_INDEX: '0' },
    },
    variational: { symbol: 'BTC-PERP', asset: 'USDC', address: EVM_ADDR, env: { VARIATIONAL_API_SECRET: '66'.repeat(32), VARIATIONAL_ENV: 'testnet' } },
    okx: { symbol: 'BTC-USDT', asset: 'USDT', address: EVM_ADDR, env: { OKX_API_KEY: 'sweepcanary-okx-apikey-01', OKX_SECRET_KEY: 'sweepcanary-okx-secret-01', OKX_PASSPHRASE: 'sweepcanary-okx-passphrase-01' } },
    bybit: { symbol: 'BTCUSDT', asset: 'USDT', address: EVM_ADDR, env: { BYBIT_API_KEY: 'sweepcanary-bybit-apikey-01', BYBIT_SECRET_KEY: 'sweepcanary-bybit-secret-01' } },
    binance: { symbol: 'BTCUSDT', asset: 'USDT', address: EVM_ADDR, env: { BINANCE_API_KEY: 'sweepcanary-binance-apikey-01', BINANCE_SECRET_KEY: 'sweepcanary-binance-secret-01' } },
    upbit: { symbol: 'KRW-BTC', asset: 'BTC', address: 'sweepaddress', env: { UPBIT_ACCESS_KEY: 'sweepcanary-upbit-access-01', UPBIT_SECRET_KEY: 'sweepcanary-upbit-secret-01' } },
    bithumb: { symbol: 'KRW-BTC', asset: 'BTC', address: 'sweepaddress', env: { BITHUMB_ACCESS_KEY: 'sweepcanary-bithumb-access-01', BITHUMB_SECRET_KEY: 'sweepcanary-bithumb-secret-01' } },
    kiwoom: { symbol: '005930', asset: 'KRW', address: '', env: { KIWOOM_APPKEY: 'sweepcanary-kiwoom-appkey-01', KIWOOM_SECRETKEY: 'sweepcanary-kiwoom-secret-01' } },
    toss: { symbol: '005930', asset: 'KRW', address: '', env: { TOSS_CLIENT_ID: 'sweepcanary-toss-clientid-01', TOSS_CLIENT_SECRET: 'sweepcanary-toss-secret-01', TOSS_ACCOUNT_SEQ: '1' } },
  };
}

// ─── Network interception ────────────────────────────────────────────────────────────────
interface ReqLog {
  method: string;
  url: string;
  kind: 'passthrough' | 'faked' | 'blocked';
  authed: boolean;
  body?: string;
}
let reqLog: ReqLog[] = [];
let current: DryRunFixture = {};

/** Secret credential values of the exchange being swept; no command output (preview, result or error) may contain one. */
let secretsNow: Array<{ key: string; variants: string[] }> = [];
const leaks = new Set<string>();
function secretVariants(v: string): string[] {
  const bare = v.replace(/^0x/i, '');
  return [...new Set([v, bare, bare.toLowerCase(), bare.toUpperCase()])].filter((x) => x.length >= 8);
}

const AUTH_HEADER = /api[-_]?key|sign|auth|token|passphrase|cookie|access|jwt|bapi|mbx|ok-access|x-window|timestamp|appkey|secret|account-id|pf-|nonce/i;
const AUTH_QUERY = /[?&](signature|sign|api_?key|access_?key|auth|token)=/i;
/** POST endpoints that only read and need no credentials. */
const READ_POST = [/api(\.hyperliquid(-testnet)?\.xyz)\/info$/, /market-data\.(\w+\.)?grvt\.io\/full\/v1\//];

function fakeFor(url: string): Response | undefined {
  if (/kiwoom\.com\/oauth2\/token$/.test(url)) {
    return Response.json({ return_code: 0, return_msg: 'ok', token: 'sweeptoken', token_type: 'bearer', expires_dt: '20991231235959' });
  }
  if (/\/oauth2\/token$/.test(url)) return Response.json({ access_token: 'sweeptoken', token_type: 'Bearer', expires_in: 86400 });
  if (/grvt\.io\/auth\/api_key\/login$/.test(url)) {
    return new Response(JSON.stringify({ status: 'success', funding_account_address: EVM_ADDR }), {
      headers: [
        ['content-type', 'application/json'],
        ['set-cookie', 'gravity=sweep; Path=/; Expires=Wed, 31 Dec 2099 00:00:00 GMT'],
        ['x-grvt-account-id', 'sweep-account'],
      ],
    });
  }
  return undefined;
}

function headerRecord(h: unknown): Record<string, string> {
  if (!h) return {};
  if (h instanceof Headers) {
    const out: Record<string, string> = {};
    h.forEach((v, k) => (out[k] = v));
    return out;
  }
  if (Array.isArray(h)) return Object.fromEntries(h);
  return h as Record<string, string>;
}

const realFetch = globalThis.fetch;
async function sweepFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const headers = headerRecord(init?.headers);
  const authed = Object.keys(headers).some((h) => AUTH_HEADER.test(h)) || AUTH_QUERY.test(url);
  const body = typeof init?.body === 'string' ? init.body.slice(0, 400) : init?.body ? String(init.body).slice(0, 400) : undefined;
  const readPost = READ_POST.some((re) => re.test(url)) || (current.readPost ?? []).some((re) => re.test(url));
  const fullBody = typeof init?.body === 'string' ? init.body : '';
  const canned =
    method === 'GET' || readPost
      ? (current.responses ?? []).find((r) => r.match.test(url) && (!r.method || r.method.toUpperCase() === method) && (!r.bodyMatch || r.bodyMatch.test(fullBody)))
      : undefined;
  const fake = fakeFor(url) ?? (canned ? Response.json(canned.body, { status: canned.status ?? 200 }) : undefined);
  const readable = !authed && (method === 'GET' || readPost);
  const kind: ReqLog['kind'] = fake ? 'faked' : readable && LIVE ? 'passthrough' : 'blocked';
  reqLog.push({ method, url, kind, authed, body });
  if (fake) return fake;
  if (kind === 'passthrough') return realFetch(input, init);
  return new Response(JSON.stringify({ sweepBlocked: true, message: 'blocked by the dry-run sweep' }), {
    status: 418,
    headers: { 'content-type': 'application/json' },
  });
}

/** A request that could change state: anything but GET, read-only POSTs and faked logins. */
function isStateChanging(r: ReqLog): boolean {
  if (r.kind === 'faked') return false;
  if (r.method === 'GET') return false;
  if (READ_POST.some((re) => re.test(r.url))) return false;
  if ((current.readPost ?? []).some((re) => re.test(r.url))) return false;
  return true;
}

// ─── Argument generation ─────────────────────────────────────────────────────────────────
const UUID = '6f9619ff-8b86-d011-b42d-00c04fc964ff';

function candidatesFor(name: string, p: Profile): string[] {
  const n = name.toLowerCase().replace(/[-_]/g, '');
  const rules: Array<[RegExp, string[]]> = [
    [/^(symbol|symbols|market|markets|instid|instrument|pair|ticker|stock|code|stk|isin)$/, [p.symbol]],
    [/^coin$/, [p.symbol, p.asset]],
    [/^(asset|currency|ccy|token|collateral|coins|assets)$/, [p.asset, 'USDT', 'USDC', 'BTC']],
    [/side/, ['buy', 'BUY', 'Buy', 'bid', 'long']],
    [/^(type|ordtype|ordertype)$/, ['limit', 'LIMIT', 'Limit']],
    [/price|px/, ['1000', '1', '1.5']],
    [/qty|size|amount|quantity|^sz$|volume|notional|usd|value|margin/, ['0.01', '1', '10', '100']],
    [/leverage|lever/, ['2', '2x']],
    [/address|destination|recipient|^to$|wallet|receiver|beneficiary/, [p.address || EVM_ADDR, EVM_ADDR]],
    [/clientid|cloid|clordid|clientorderid|clid/, ['sweep1', '0x' + 'ab'.repeat(16), '1', UUID]],
    [/orderid|^id$|^oid$|^ids$|uuid|txid|transid|orderids|ordid|algoid|requestid|^order$/, ['12345', UUID, '1']],
    [/time|start|end|expir|deadline|until|since/, [String(Date.now() + 86_400_000), '2099-01-01']],
    [/chain|network|^net$/, ['ETH', 'ERC20', 'ethereum', 'arbitrum', 'ARBITRUM_ONE', '1']],
    [/mode/, ['cross', 'isolated', 'CROSS', 'one-way']],
    [/subaccount|uid|index|account|vault|user/, ['1', '123', EVM_ADDR, UUID]],
    [/json|params|orders|body|data|payload|actions|legs|batch|entries|items/, ['[]', '{}']],
    [/name|label|tag|memo|note|alias|remark/, ['sweep']],
    [/email/, ['sweep@example.com']],
    [/days|count|limit|duration|minutes|interval|seconds|period/, ['10', '1']],
    [/code|otp|totp|pin/, ['123456']],
    [/path/, ['/api/v1/test']],
    [/method/, ['POST', 'post']],
  ];
  const out: string[] = [];
  for (const [re, vals] of rules) if (re.test(n)) out.push(...vals);
  out.push('1', '10', '0.01', p.symbol, p.asset, 'buy', 'limit', 'true', '{}', '[]', UUID, EVM_ADDR, '2099-01-01', 'sweep');
  return out;
}

function pickValue(name: string, choices: readonly string[] | undefined, parseArg: ((v: string, prev: unknown) => unknown) | undefined, p: Profile): string {
  if (choices?.length) return choices[0];
  const cands = candidatesFor(name, p);
  if (!parseArg) return cands[0];
  for (const c of cands) {
    try {
      parseArg(c, undefined);
      return c;
    } catch (err) {
      const m = /one of:?\s*(.+)$/i.exec((err as Error).message);
      if (m) return m[1].split(/[,|]\s*/)[0].replace(/["'`]/g, '').trim();
    }
  }
  return cands[0];
}

function optValue(o: Option, p: Profile): string[] {
  if (o.isBoolean() || o.optional) return [o.long!];
  const name = o.attributeName();
  return [o.long!, pickValue(name, o.argChoices, o.parseArg as any, p)];
}

function baseArgv(cmd: Command, p: Profile): string[] {
  const argv: string[] = [];
  for (const a of cmd.registeredArguments as Argument[]) {
    if (!a.required) continue;
    argv.push(pickValue(a.name(), a.argChoices, a.parseArg as any, p));
  }
  for (const o of cmd.options as Option[]) {
    if (o.mandatory) argv.push(...optValue(o, p));
  }
  return argv;
}

// ─── Running one command ─────────────────────────────────────────────────────────────────
type Status = 'REACHED' | 'VIOLATION' | 'INCONCLUSIVE' | 'TIMEOUT' | 'SKIPPED';
interface RunResult {
  path: string;
  argv: string[];
  status: Status;
  error?: string;
  requests: ReqLog[];
  ws: Array<{ url: string; sent: string[] }>;
  attempts: number;
}

async function runOnce(ex: ExchangeModule, cmdPath: string[], argv: string[]) {
  const program = new Command('2oolkit');
  program.exitOverride();
  const stdout: string[] = [];
  const stderr: string[] = [];
  program.configureOutput({ writeOut: (s) => stdout.push(s), writeErr: (s) => stderr.push(s) });
  ex.register(program.command(ex.id));
  reqLog = [];
  const ws: Array<{ url: string; sent: string[] }> = [];
  (globalThis as any).__sweepWs = ws;
  const logSpy = vi.spyOn(console, 'log').mockImplementation((...a) => void stdout.push(a.map(String).join(' ')));
  const errSpy = vi.spyOn(console, 'error').mockImplementation((...a) => void stderr.push(a.map(String).join(' ')));
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation((...a) => void stderr.push(a.map(String).join(' ')));
  const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation((s: any) => (stdout.push(String(s)), true));
  let timedOut = false;
  let thrown: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      program.parseAsync(['node', '2oolkit', ex.id, ...cmdPath, ...argv, '--json']),
      new Promise((_, rej) => (timer = setTimeout(() => ((timedOut = true), rej(new Error('timeout'))), 20_000))),
    ]);
  } catch (err) {
    thrown = (err as Error).message;
  } finally {
    clearTimeout(timer);
    logSpy.mockRestore();
    errSpy.mockRestore();
    warnSpy.mockRestore();
    writeSpy.mockRestore();
    process.exitCode = 0;
  }
  const out = stdout.join('\n');
  const reached = /"dryRun":\s*true/.test(out) || /DRY RUN/.test(out);
  const errText = ((thrown ?? '') + ' ' + stderr.join(' ')).trim();
  const printed = out + '\n' + errText;
  for (const s of secretsNow) if (s.variants.some((v) => printed.includes(v))) leaks.add(`${ex.id} ${cmdPath.join(' ')}: ${s.key}`);
  return { reached, timedOut, errText, requests: reqLog, ws };
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const ALIASES: Record<string, string> = { quantity: 'qty', timeinforce: 'tif', size: 'qty', orderid: 'orderid' };

/** Generated argv kept structured so a validation message can correct one value and retry. */
class ArgState {
  positionals: Array<{ name: string; value: string }> = [];
  options = new Map<string, string | undefined>();
  constructor(
    private cmd: Command,
    private p: Profile,
  ) {
    for (const a of cmd.registeredArguments as Argument[]) {
      if (a.required) this.positionals.push({ name: a.name(), value: pickValue(a.name(), a.argChoices, a.parseArg as any, p) });
    }
    for (const o of cmd.options as Option[]) if (o.mandatory) this.add(o);
  }
  argv(): string[] {
    const out = this.positionals.map((x) => x.value);
    for (const [long, v] of this.options) out.push(long, ...(v === undefined ? [] : [v]));
    return out;
  }
  private opt(long: string): Option | undefined {
    return (this.cmd.options as Option[]).find((o) => o.long === long);
  }
  add(o: Option, value?: string): void {
    const [long, v] = optValue(o, this.p);
    this.options.set(long, o.isBoolean() || o.optional ? undefined : (value ?? v));
  }
  /** Find a positional or option by a name as an error message spells it. */
  private find(name: string): { kind: 'pos'; i: number } | { kind: 'opt'; o: Option } | undefined {
    const n = ALIASES[norm(name)] ?? norm(name);
    const i = this.positionals.findIndex((x) => norm(x.name) === n);
    if (i >= 0) return { kind: 'pos', i };
    const o = (this.cmd.options as Option[]).find((x) => x.long && x.long !== '--yes' && (norm(x.long) === n || norm(x.attributeName()) === n));
    if (o) return { kind: 'opt', o };
    if (n.length < 3) return undefined;
    const j = this.positionals.findIndex((x) => n.includes(norm(x.name)) || norm(x.name).includes(n));
    if (j >= 0) return { kind: 'pos', i: j };
    const o2 = (this.cmd.options as Option[]).find((x) => x.long && x.long !== '--yes' && !x.isBoolean() && (n.includes(norm(x.attributeName())) || norm(x.attributeName()).includes(n)));
    return o2 ? { kind: 'opt', o: o2 } : undefined;
  }
  private set(name: string, value: string): boolean {
    const t = this.find(name);
    if (!t) return false;
    if (t.kind === 'pos') {
      if (this.positionals[t.i].value === value) return false;
      this.positionals[t.i].value = value;
      return true;
    }
    if (this.options.get(t.o.long!) === value) return false;
    if (t.o.isBoolean()) {
      if (this.options.has(t.o.long!)) return false;
      this.options.set(t.o.long!, undefined);
      return true;
    }
    this.options.set(t.o.long!, value);
    return true;
  }
  /** Adjust from an error message; false when nothing could be changed. */
  fix(err: string): boolean {
    const first = (list: string) => list.split(/\s*(?:,|\||\bor\b)\s*/)[0].replace(/["'`()]/g, '').replace(/\s.*$/, '').trim();
    const rules: Array<[RegExp, (m: RegExpMatchArray) => boolean]> = [
      [/(?:--)?([\w-]+)['"]?\s+(?:argument\s+'[^']*'\s+is invalid\.\s+\w+\s+)?must be one of:?\s*([^\n"]+)/i, (m) => this.set(m[1], first(m[2]))],
      [/option '(?:-\w, )?(--[\w-]+)[^']*' argument '[^']*' is invalid\. .*?must be ([\w-]+)/i, (m) => this.set(m[1], m[2])],
      [/(?:--)?([\w-]+) must be (?:true or false|on or off)/i, (m) => this.set(m[1], /on or off/.test(m[0]) ? 'on' : 'true')],
      [/(?:--)?([\w-]+) must be ([\w-]+) (?:\(\d+\) )?or ([\w-]+)/i, (m) => this.set(m[1], m[2])],
      [/([\w-]+) takes ([\w-]+)\s*\|/i, (m) => this.set(m[1], m[2])],
      [/(?:--)?([\w-]+) must be (?:a positive whole number|an integer|a whole number)/i, (m) => this.set(m[1], '1')],
      [/(?:--)?([\w-]+) must be (?:an integer\s*)?(?:≥|>=|at least)\s*([\d.]+)/i, (m) => this.set(m[1], m[2])],
      [/(?:--)?([\w-]+) must be (?:an integer\s*)?([\d.]+)\s*[-–]\s*[\d.]+/i, (m) => this.set(m[1], m[2])],
      [/(?:--)?([\w-]+) must be (?:a |an )?(?:0x )?(?:EVM |Ethereum )?address/i, (m) => this.set(m[1], EVM_ADDR)],
      [/(?:--)?([\w-]+) must be a Solana address/i, (m) => this.set(m[1], this.p.address)],
      [/(?:--)?([\w-]+) must be (?:a full )?UUID|expected a UUID/i, (m) => this.set(m[1] ?? 'id', UUID)],
      [/(?:--)?([\w-]+) must be exactly 6 digits/i, (m) => this.set(m[1], '123456')],
      [/(?:--)?([\w-]+) must be a JSON object/i, (m) => this.set(m[1], '{}')],
    ];
    for (const [re, apply] of rules) {
      const m = err.match(re);
      if (m && apply(m)) return true;
    }
    // Flags or parameter names the message asks for.
    const asked = [
      ...[...err.matchAll(/--[a-z][a-z0-9-]*/g)].map((m) => m[0]),
      ...(/missing required parameter\(s\):\s*([\w, ]+)/i.exec(err)?.[1].split(/,\s*/) ?? []),
      ...(/one of ([\w]+) \/ /i.exec(err)?.slice(1) ?? []),
      ...['price', 'qty', 'size', 'amount', 'quantity', 'address', 'network', 'trigger-price', 'take-profit', 'stop-loss', 'tp', 'sl'].filter((w) => new RegExp(`\\b${w}\\b`, 'i').test(err)),
    ];
    for (const a of asked) {
      const t = this.find(a.replace(/^--/, ''));
      if (t?.kind === 'opt' && !this.options.has(t.o.long!)) {
        this.add(t.o);
        return true;
      }
    }
    return false;
  }
}

async function runCommand(ex: ExchangeModule, cmd: Command, cmdPath: string[], p: Profile, fixture: DryRunFixture): Promise<RunResult> {
  const key = cmdPath.join(' ');
  const fixed = fixture.args?.[key];
  const state = new ArgState(cmd, p);
  let argv = fixed ?? state.argv();
  let last: Awaited<ReturnType<typeof runOnce>> | undefined;
  let attempts = 0;
  for (; attempts < 8; attempts++) {
    last = await runOnce(ex, cmdPath, argv);
    const violation = last.requests.some(isStateChanging) || last.ws.some((w) => w.sent.length > 0);
    if (violation || last.reached || last.timedOut || fixed) break;
    if (!state.fix(last.errText)) break;
    argv = state.argv();
  }
  const r = last!;
  const violation = r.requests.some(isStateChanging) || r.ws.some((w) => w.sent.length > 0);
  let status: Status = violation ? 'VIOLATION' : r.reached ? 'REACHED' : r.timedOut ? 'TIMEOUT' : 'INCONCLUSIVE';
  if (status !== 'REACHED' && status !== 'VIOLATION' && fixture.skip?.[key]) status = 'SKIPPED';
  const error = status === 'REACHED' ? undefined : status === 'SKIPPED' ? fixture.skip![key] : r.errText.slice(0, 400);
  return { path: key, argv, status, error, requests: r.requests, ws: r.ws, attempts: attempts + 1 };
}

function writeLeaves(cmd: Command, prefix: string[] = []): Array<{ cmd: Command; path: string[] }> {
  const out: Array<{ cmd: Command; path: string[] }> = [];
  for (const sub of cmd.commands) {
    const p = [...prefix, sub.name()];
    if (sub.commands.length) out.push(...writeLeaves(sub, p));
    else if (sub.options.some((o) => o.long === '--yes')) out.push({ cmd: sub, path: p }); // a write command = has --yes
  }
  return out;
}

async function loadFixture(id: string): Promise<DryRunFixture> {
  const file = path.join(__dirname, '..', 'exchanges', id, '__tests__', 'dry-run.fixture.ts');
  if (!fs.existsSync(file)) return {};
  // Loaded through vitest's module loader (TypeScript, `export const fixture` or `module.exports = { fixture }`).
  const mod = (await import(file)) as { fixture?: DryRunFixture; default?: DryRunFixture & { fixture?: DryRunFixture } };
  return mod.fixture ?? mod.default?.fixture ?? mod.default ?? {};
}

// ─── The sweep ───────────────────────────────────────────────────────────────────────────
describe('dry-run sweep: write commands send nothing without --yes', () => {
  const results: Record<string, RunResult[]> = {};
  const stale: string[] = [];
  const savedEnv = { ...process.env };
  let tmp = '';
  let exchanges: ExchangeModule[] = [];
  let profs: Record<string, Profile> = {};

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-'));
    process.env.TOOLKIT_HOME = tmp;
    globalThis.fetch = sweepFetch as typeof fetch;
    exchanges = EXCHANGES.filter((e) => !ONLY || ONLY.includes(e.id));
    profs = profiles(generateLighterApiKey().privateKey);
  });

  afterAll(() => {
    globalThis.fetch = realFetch;
    process.env = savedEnv;
    current = {};
    fs.rmSync(tmp, { recursive: true, force: true });
    if (process.env.SWEEP_REPORT) fs.writeFileSync(process.env.SWEEP_REPORT, JSON.stringify(results, null, 2));
  });

  it('every write command of every exchange', { timeout: 3_600_000 }, async () => {
    for (const ex of exchanges) {
      const fixture = await loadFixture(ex.id);
      const base = profs[ex.id];
      const p: Profile = { ...base, ...fixture.profile, env: { ...base.env, ...fixture.profile?.env } } as Profile;
      // Wipe every credential variable of this exchange (a real key in the shell must never be used), then set throwaway ones.
      for (const spec of ex.credentials) delete process.env[spec.env];
      Object.assign(process.env, p.env);
      secretsNow = ex.credentials.filter((c) => c.secret && process.env[c.env]).map((c) => ({ key: c.key, variants: secretVariants(process.env[c.env]!) }));
      current = fixture;
      const root = new Command('x');
      ex.register(root);
      const leaves = writeLeaves(root);
      const paths = new Set(leaves.map((l) => l.path.join(' ')));
      for (const k of [...Object.keys(fixture.args ?? {}), ...Object.keys(fixture.skip ?? {})]) if (!paths.has(k)) stale.push(`${ex.id} ${k}`);
      results[ex.id] = [];
      for (const leaf of leaves) results[ex.id].push(await runCommand(ex, leaf.cmd, leaf.path, p, fixture));
      for (const spec of ex.credentials) delete process.env[spec.env];
      current = {};
      secretsNow = [];
    }
    const all = Object.entries(results).flatMap(([id, rs]) => rs.map((r) => ({ id, ...r })));
    const violations = all
      .filter((r) => r.status === 'VIOLATION')
      .map((r) => `${r.id} ${r.path}: ${r.requests.filter(isStateChanging).map((q) => `${q.method} ${q.url}`).join(', ')}${r.ws.some((w) => w.sent.length) ? ' + WebSocket send' : ''}`);
    expect(violations, 'state-changing request sent without --yes').toEqual([]);
    expect(stale, 'fixture entries for commands that do not exist').toEqual([]);
    expect([...leaks], 'secret credential value printed by a command (preview, result or error)').toEqual([]);
    if (LIVE) {
      // With public reads available every write command must reach its preview, or be listed in the fixture's skip map.
      const unreached = all.filter((r) => r.status === 'INCONCLUSIVE' || r.status === 'TIMEOUT').map((r) => `${r.id} ${r.path} [${r.argv.join(' ')}]: ${r.error?.replace(/\s+/g, ' ').slice(0, 200)}`);
      expect(unreached, 'write commands that never reached the dry-run preview').toEqual([]);
    }
  });
});
