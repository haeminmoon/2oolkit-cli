import type { Command } from 'commander';
import { InvalidArgumentError } from 'commander';
import { parseList, readCommand, withOutput } from '../../../core/cli';
import { quoteCode, usSymbol, normalizeUsExchange } from '../builders';
import type { KiwoomClient } from '../client';
import { KIWOOM_REALTIME_TYPES, findRealtimeType } from '../endpoints';
import type { KiwoomRealtime, RealtimeEvent, RealtimeItem } from '../realtime';
import { client, kaction, parsePositive } from './shared';

export interface StreamOptions {
  count?: number;
  duration?: number;
  names?: boolean;
}

export function withStreamOptions(cmd: Command): Command {
  return cmd
    .option('--count <n>', 'exit after n messages', parsePositive('count'))
    .option('--duration <sec>', 'exit after this many seconds', parsePositive('duration'))
    .option('--names', 'add Korean field names (`fields`) next to the raw FID `values`');
}

/** One NDJSON line per realtime entry. */
export function eventLine(ev: RealtimeEvent): string {
  return JSON.stringify(ev);
}

/**
 * Drive a realtime connection until --count / --duration / Ctrl-C / server SYSTEM frame or close.
 * `setup` sends the registrations once logged in; `onStart` output (e.g. an initial condition list)
 * is printed as a line too.
 */
export function runStream(rt: KiwoomRealtime, opts: StreamOptions, setup: () => Promise<unknown>, cleanup?: () => Promise<unknown>): Promise<undefined> {
  return new Promise((resolve, reject) => {
    let seen = 0;
    let done = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = async (err?: Error) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      process.removeListener('SIGINT', onSigint);
      if (cleanup && rt.connected) await cleanup().catch(() => undefined);
      rt.close();
      if (err) reject(err);
      else resolve(undefined);
    };
    const onSigint = () => void finish();
    rt.on('real', (ev: RealtimeEvent) => {
      if (done) return;
      console.log(eventLine(ev));
      seen += 1;
      if (opts.count && seen >= opts.count) void finish();
    });
    rt.on('system', (msg: unknown) => {
      console.error(`server: ${JSON.stringify(msg)}`);
      void finish();
    });
    rt.on('close', (code: number) => void finish(done ? undefined : new Error(`Kiwoom WebSocket closed by server (code ${code})`)));
    rt.on('error', (err: Error) => console.error(`warning: ${err.message}`));
    process.once('SIGINT', onSigint);
    if (opts.duration) timer = setTimeout(() => void finish(), opts.duration * 1000);
    rt.connect()
      .then(setup)
      .catch((err: Error) => finish(err));
  });
}

/** `NVDA:ND` / `NVDA` (exchange looked up via usa10098) → {jmcode, stex_tp}. */
async function usItems(c: KiwoomClient, list: string[]): Promise<RealtimeItem[]> {
  const out: RealtimeItem[] = [];
  for (const raw of list) {
    const [sym, ex] = raw.split(':');
    const jmcode = usSymbol(sym);
    out.push({ jmcode, stex_tp: ex ? normalizeUsExchange(ex) : await c.resolveUsExchange(jmcode) });
  }
  return out;
}

function checkTypes(types: string[], market: 'domestic' | 'us'): void {
  for (const t of types) {
    const spec = findRealtimeType(t);
    if (!spec) throw new InvalidArgumentError(`unknown realtime type "${t}" (see \`2oolkit kiwoom stream types\`)`);
    if (spec.market !== market) throw new InvalidArgumentError(`realtime type ${t} is a ${spec.market} feed — use --market ${spec.market}`);
    if (t === '02' || t === 'S2') throw new InvalidArgumentError(`realtime type ${t} is pushed by a condition watch, not registered with REG — use \`kiwoom condition watch <seq>\``);
  }
}

async function subscribe(o: StreamOptions & { types: string[]; items: string[]; market: 'domestic' | 'us'; group?: string; replace?: boolean }) {
  checkTypes(o.types, o.market);
  const c = client();
  const items: RealtimeItem[] = o.market === 'us' ? await usItems(c, o.items) : o.items.map((i) => (/^\d{3}$|^[A-Z]{3}$/i.test(i) ? i.toUpperCase() : quoteCode(i)));
  const rt = c.realtime({ market: o.market, reconnect: false, decode: o.names });
  return runStream(rt, o, () => rt.register(items, o.types, { group: o.group, refresh: !o.replace }));
}

const SHORTCUTS: Array<{ name: string; types: string[]; market: 'domestic' | 'us'; items: 'required' | 'optional' | 'none'; what: string }> = [
  { name: 'trades', types: ['0B'], market: 'domestic', items: 'required', what: 'trades / last price (0B 주식체결)' },
  { name: 'orderbook', types: ['0D'], market: 'domestic', items: 'required', what: '10-level order book (0D 주식호가잔량)' },
  { name: 'best-quote', types: ['0C'], market: 'domestic', items: 'required', what: 'best bid/ask (0C 주식우선호가)' },
  { name: 'expected', types: ['0H'], market: 'domestic', items: 'required', what: 'auction expected execution (0H 주식예상체결)' },
  { name: 'program', types: ['0w'], market: 'domestic', items: 'required', what: 'program trading per stock (0w 종목프로그램매매)' },
  { name: 'brokers', types: ['0F'], market: 'domestic', items: 'required', what: "today's brokers (0F 주식당일거래원)" },
  { name: 'vi', types: ['1h'], market: 'domestic', items: 'optional', what: 'VI triggers/releases; all stocks when no symbols (1h VI발동/해제)' },
  { name: 'sector', types: ['0J'], market: 'domestic', items: 'required', what: 'sector index ticks, e.g. 001 101 (0J 업종지수)' },
  { name: 'market-status', types: ['0s'], market: 'domestic', items: 'none', what: 'session open/close notices (0s 장시작시간)' },
  { name: 'orders', types: ['00'], market: 'domestic', items: 'none', what: "this account's order accepts/fills/cancels (00 주문체결)" },
  { name: 'balance', types: ['04'], market: 'domestic', items: 'none', what: "this account's balance changes (04 잔고)" },
  { name: 'us-trades', types: ['FE'], market: 'us', items: 'required', what: 'US last trades, items NVDA or NVDA:ND (FE 미국주식 실시간 체결가)' },
  { name: 'us-orderbook', types: ['FT'], market: 'us', items: 'required', what: 'US 10-level book (FT 미국주식 10호가)' },
  { name: 'us-orders', types: ['F4', 'F5'], market: 'us', items: 'optional', what: 'US order confirmations and fills for this account (F4/F5)' },
];

export function registerStreamCommands(root: Command): void {
  const stream = root.command('stream').description('Realtime WebSocket feeds as NDJSON (실시간시세; credentials required)');

  withStreamOptions(
    readCommand(stream, 'subscribe', 'Register any realtime types for any items (REG) and print each update')
      .requiredOption('-t, --types <types>', 'realtime type codes, comma separated (e.g. 0B,0D)', parseList)
      .option('-i, --items <items>', 'symbols/codes, comma separated (US: NVDA:ND)', parseList, [])
      .option('--market <market>', 'domestic | us', 'domestic')
      .option('--group <n>', 'registration group number (grp_no)', '1')
      .option('--replace', 'replace earlier registrations of the group (refresh 0)'),
  ).action(
    kaction(async (opts) => {
      if (opts.market !== 'domestic' && opts.market !== 'us') throw new InvalidArgumentError('--market must be domestic or us');
      return subscribe({ ...opts, types: opts.types, items: opts.items });
    }),
  );

  for (const s of SHORTCUTS) {
    const usage = s.items === 'required' ? `${s.name} <symbols...>` : s.items === 'optional' ? `${s.name} [symbols...]` : s.name;
    withStreamOptions(readCommand(stream, usage, `Stream ${s.what}`)).action(
      kaction(async (...args: any[]) => {
        const opts = args[args.length - 2] as StreamOptions;
        const items = s.items === 'none' ? [] : ((args[0] as string[] | undefined) ?? []).flatMap((x) => parseList(x));
        return subscribe({ ...opts, types: s.types, items, market: s.market });
      }),
    );
  }

  withOutput(stream.command('types').description('List every realtime type (no network)')).action(
    kaction(async () =>
      KIWOOM_REALTIME_TYPES.map((t) => ({ type: t.type, market: t.market, name: t.name, item: t.accountLevel ? '(account — no item)' : t.item, fids: Object.keys(t.fields).length })),
    ),
  );

  withOutput(stream.command('fields <type>').description('FID → field name table of one realtime type (no network)')).action(
    kaction(async (type: string) => {
      const t = findRealtimeType(type);
      if (!t) throw new InvalidArgumentError(`unknown realtime type "${type}"`);
      return Object.entries(t.fields).map(([fid, name]) => ({ fid, name }));
    }),
  );
}
