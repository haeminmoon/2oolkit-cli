import * as fs from 'fs';
import * as path from 'path';
import type { Command } from 'commander';
import { namedCode } from '../../../core/codes';
import { parseInteger, parseList, parseTime } from '../../../core/cli';
import { getConfigDir, missingCredentials, requireCredentials, resolveCredentials, type ResolvedCredentials } from '../../../core/config';
import { ActionableError } from '../../../core/errors';
import { isJson, type OutputOptions } from '../../../core/output';
import { checkOrderLimits, resolveTimeInForce, resolveTriggerBy, resolveTriggerType, toNanos, type OrderContext } from '../builders';
import { GrvtClient, type GrvtClientOptions } from '../client';
import { DEFAULT_ORDER_TTL_MS } from '../constants';
import { GRVT_CREDENTIALS } from '../credentials';
import type { GrvtSession, GrvtSessionStore } from '../session';
import type { GrvtOrder, GrvtOrderInput, GrvtPage } from '../types';
import { writePrivateFile } from '../../../core/files';

export const ID = 'grvt';

/** Session cache under ~/.2oolkit/cache/ (0600), so each CLI call doesn't log in again. */
export class FileSessionStore implements GrvtSessionStore {
  constructor(private readonly dir = path.join(getConfigDir(), 'cache')) {}

  private file(key: string): string {
    return path.join(this.dir, `grvt-session-${key}.json`);
  }

  load(key: string): GrvtSession | undefined {
    try {
      return JSON.parse(fs.readFileSync(this.file(key), 'utf-8')) as GrvtSession;
    } catch {
      return undefined;
    }
  }

  save(key: string, session: GrvtSession): void {
    writePrivateFile(this.file(key), JSON.stringify(session));
  }

  clear(key: string): void {
    try {
      fs.unlinkSync(this.file(key));
    } catch {
      /* already gone */
    }
  }
}

export function settings(): ResolvedCredentials {
  return resolveCredentials(ID, GRVT_CREDENTIALS);
}

/** The broker tag a setting or `--broker` names, or `''` for none (unset, or a word that means none). */
export function normalizeBroker(v: string | undefined): string {
  return namedCode(v) ?? '';
}

export function loginMethod(s: ResolvedCredentials): 'api_key' | 'wallet' {
  const v = (s.login ?? 'api_key').toLowerCase().replace('-', '_');
  if (v === 'api_key' || v === 'apikey') return 'api_key';
  if (v === 'wallet') return 'wallet';
  throw new ActionableError(`unknown login method "${s.login}"`, `2oolkit config set ${ID} login api_key   (or wallet)`);
}

function clientOptions(s: ResolvedCredentials, extra: Partial<GrvtClientOptions> = {}): GrvtClientOptions {
  return {
    ...extra,
    env: s.env,
    loginMethod: loginMethod(s),
    broker: normalizeBroker(s.broker),
    builder: s.builder,
    builderFee: s.builderFee,
    sessionStore: new FileSessionStore(),
  };
}

export function publicClient(): GrvtClient {
  return new GrvtClient({}, { env: settings().env });
}

/** Client with credentials. login=wallet needs only the signing key (apiSecret); api_key login needs both keys. */
export function privateClient(extra: Partial<GrvtClientOptions> = {}): GrvtClient {
  const s = settings();
  if (loginMethod(s) === 'wallet') {
    if (!s.apiSecret) throw missingCredentials(ID, ['apiSecret'], `${ID}: login=wallet needs apiSecret (env GRVT_SECRET_KEY)`, `2oolkit config set ${ID} apiSecret`);
    return new GrvtClient({ apiSecret: s.apiSecret, subAccountId: s.subAccountId }, clientOptions(s, extra));
  }
  const c = requireCredentials(ID, GRVT_CREDENTIALS);
  return new GrvtClient({ apiKey: c.apiKey, apiSecret: c.apiSecret, subAccountId: c.subAccountId }, clientOptions(c, extra));
}

/**
 * The documented pre-send order checks (min size, tick, min notional, size step) against live instrument limits
 * (public market data). Throws an ActionableError with the nearest valid values; `--no-check` skips it.
 */
export async function preflightOrders(orders: GrvtOrder[], opts: { check?: boolean }): Promise<void> {
  if (opts.check === false) return;
  const client = publicClient();
  const metas = await client.instrumentMetas(orders.flatMap((o) => o.legs.map((l) => l.instrument)));
  for (const o of orders) {
    const r = checkOrderLimits(o, metas);
    if (r) throw new ActionableError(`${r.message} (server code ${r.server_code})`, 'fix the order, or pass --no-check to skip the pre-send checks');
  }
}

/** Order-building context from settings + `--sub-account` (no network, no credentials needed). */
export function orderContext(opts: { subAccount?: string } = {}): OrderContext {
  const s = settings();
  return {
    subAccountId: subAccount(opts),
    broker: normalizeBroker(s.broker),
    builder: s.builder,
    builderFee: s.builderFee,
    orderTtlMs: DEFAULT_ORDER_TTL_MS,
  };
}

/** Sub account from `--sub-account` or the setting, else an actionable error. */
export function subAccount(opts: { subAccount?: string }): string {
  const id = opts.subAccount ?? settings().subAccountId;
  if (!id) {
    throw new ActionableError(
      'no trading account: pass --sub-account <id>',
      `2oolkit config set ${ID} subAccountId <id>   (\`2oolkit grvt subaccount list\` / \`account session\` show yours)`,
    );
  }
  if (!/^\d+$/.test(id)) throw new ActionableError(`sub account id must be a number, got "${id}"`);
  return id;
}

/** Paginated result: rows for tables (cursor on stderr), the full `{ result, next }` for JSON. */
export function page<T>(res: GrvtPage<T> | undefined, opts: OutputOptions) {
  if (isJson(opts)) return res;
  if (res?.next) console.error(`next cursor: ${res.next}`);
  return res?.result ?? res;
}

export function ns(ms: number | undefined): string | undefined {
  return ms === undefined ? undefined : toNanos(ms);
}

// ─── shared options ───────────────────────────────────────────────────────

export const int = (name: string) => (v: string) => parseInteger(v, name);

export function withSub(cmd: Command): Command {
  return cmd.option('--sub-account <id>', 'trading account (sub account) id; default: subAccountId setting');
}

export function withRange(cmd: Command): Command {
  return cmd
    .option('--start <time>', 'start time (epoch ms/s or ISO date)', (v) => parseTime(v, 'start'))
    .option('--end <time>', 'end time (epoch ms/s or ISO date)', (v) => parseTime(v, 'end'))
    .option('--limit <n>', 'page size (default 500, max 1000)', int('limit'))
    .option('--cursor <cursor>', 'cursor from a previous page (`next`)');
}

export function withKind(cmd: Command): Command {
  return cmd
    .option('--kind <kinds>', 'PERPETUAL,SPOT_SWAP,STABLE_PERP,FUTURE,CALL,PUT (or perp, spot, sfp)', parseList)
    .option('--base <currencies>', 'base currency filter, e.g. BTC,ETH', parseList)
    .option('--quote <currencies>', 'quote currency filter, e.g. USDT', parseList);
}

export function rangeFrom(opts: { start?: number; end?: number; limit?: number; cursor?: string }) {
  return { startTime: opts.start, endTime: opts.end, limit: opts.limit, cursor: opts.cursor };
}

export function kindFrom(opts: { kind?: string[]; base?: string[]; quote?: string[] }) {
  return { kind: opts.kind, base: opts.base, quote: opts.quote };
}

/** Order flags shared by create / replace / batch entries. */
export function withOrderFlags(cmd: Command, required = true): Command {
  const req = (flags: string, desc: string, parser?: (v: string) => unknown) =>
    required ? cmd.requiredOption(flags, desc, parser as never) : cmd.option(flags, desc, parser as never);
  req('-s, --symbol <instrument>', 'instrument, e.g. BTC_USDT_Perp, ETH_USDT_SpotSwap');
  req('--side <side>', 'buy | sell');
  req('-q, --qty <size>', 'size in base currency');
  return cmd
    .option('-t, --type <type>', 'limit | market (default: limit when --price is given)')
    .option('-p, --price <price>', 'limit price')
    .option('--tif <tif>', 'gtt | ioc | fok | aon | rpi (default gtt)')
    .option('--post-only', 'maker only (gtt/aon)')
    .option('--reduce-only', 'only reduce the position')
    .option('--client-id <id>', 'client order id (uint64; generated when omitted)')
    .option('--trigger-type <tp|sl>', 'make it a take-profit / stop-loss trigger order')
    .option('--trigger-price <price>', 'trigger price')
    .option('--trigger-by <src>', 'last | mark | index | mid (default last)')
    .option('--close-position', 'trigger closes the whole position')
    .option('--slippage-bps <bps>', 'max slippage from mark for IOC limit orders (800 = 8%)', int('slippage-bps'))
    .option('--rfq-id <id>', 'accept an RFQ (stable-funding perps; IOC or FOK limit order on the RFQ instrument)')
    .option('--broker <tag>', 'metadata.broker (default: the broker setting, when one is set; none to omit)')
    .option('--builder <address>', 'builder main account id (default: builder setting)')
    .option('--builder-fee <percent>', 'builder fee in percent, e.g. 0.001')
    .option('--expiration <time>', 'signature expiry (GTT orders expire with it; default now + 28 days; max 30 days, TP/SL 180)', (v) =>
      parseTime(v, 'expiration'),
    )
    .option('--no-check', 'skip the pre-send min-size / tick / min-notional checks');
}

/** CLI / JSON order spec → GrvtOrderInput. Exported for tests and `order batch`. */
export function orderInputFromFlags(o: Record<string, unknown>): GrvtOrderInput {
  const str = (k: string) => (o[k] === undefined || o[k] === null ? undefined : String(o[k]));
  const side = str('side')?.toLowerCase();
  if (side !== 'buy' && side !== 'sell') throw new ActionableError('--side must be buy or sell');
  const instrument = str('symbol') ?? str('instrument');
  if (!instrument) throw new ActionableError('--symbol is required');
  const size = str('qty') ?? str('size');
  if (!size) throw new ActionableError('--qty is required');
  const type = str('type')?.toLowerCase();
  if (type && type !== 'limit' && type !== 'market') throw new ActionableError('--type must be limit or market');
  const triggerType = str('triggerType');
  const triggerPrice = str('triggerPrice');
  if (!!triggerType !== !!triggerPrice) throw new ActionableError('--trigger-type and --trigger-price go together');
  const expiration = o.expiration as number | string | undefined;
  const broker = str('broker');
  const rfqId = str('rfqId');
  return {
    instrument,
    side,
    size,
    price: str('price'),
    type: type as 'limit' | 'market' | undefined,
    timeInForce: str('tif') ? resolveTimeInForce(str('tif')!) : undefined,
    postOnly: !!o.postOnly,
    reduceOnly: !!o.reduceOnly,
    clientOrderId: str('clientId'),
    trigger: triggerType
      ? {
          type: resolveTriggerType(triggerType),
          triggerPrice: triggerPrice!,
          triggerBy: str('triggerBy') ? resolveTriggerBy(str('triggerBy')!) : undefined,
          closePosition: !!o.closePosition,
        }
      : undefined,
    slippageBps: o.slippageBps === undefined ? undefined : Number(o.slippageBps),
    broker: broker === undefined ? undefined : normalizeBroker(broker),
    builder: str('builder'),
    builderFee: str('builderFee'),
    subAccountId: str('subAccount'),
    expiration: typeof expiration === 'number' ? toNanos(expiration) : expiration,
    metadata: rfqId ? { rfq_id: rfqId } : undefined,
  };
}
