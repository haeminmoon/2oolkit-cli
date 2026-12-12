import { Command, InvalidArgumentError } from 'commander';
import Decimal from 'decimal.js';
import { action, confirmWrite, oneOf, parseInteger, parseJson, parseTime, readCommand, withWrite, writeCommand } from '../../core/cli';
import { requireCredentials, resolveCredentials } from '../../core/config';
import { ActionableError, ExchangeError } from '../../core/errors';
import type { HttpMethod, QueryParams } from '../../core/http';
import { isJson, type OutputOptions } from '../../core/output';
import { uuid } from '../../core/jwt';
import {
  buildPlaceOrderBody,
  requestTarget,
  VariationalClient,
  type ChildOrderParams,
  type ListPageParams,
  type VariationalPlaceOrderParams,
} from './client';
import {
  CHILD_ORDER_SIZES,
  CLIENT_ORDER_ID_PATTERN,
  CONTRACT_TYPES,
  DECIMAL_PATTERN,
  ORDER_TYPES,
  PAGE_LIMIT_MAX,
  SIDES,
  TRIGGER_BY,
  VARIATIONAL_ENVS,
  type VariationalEnv,
} from './constants';
import { VARIATIONAL_CREDENTIALS } from './credentials';
import { normalizePriceSymbol, VariationalPriceStream } from './prices';
import { findListing, fundingRow, listingRow, platformSummary, quoteRows, suggestTickers } from './stats';
import type { ChildOrderSize, Page, PlatformStats, Side, StatsListing, TriggerBy } from './types';

const ID = 'variational';

// ─── Flag parsers ────────────────────────────────────────────────────────

/** Omni request decimal: unsigned, ≤16 integer digits, ≤12 decimals, no exponent. */
export function parseOmniDecimal(value: string, name = 'value'): string {
  const v = value.trim();
  if (!DECIMAL_PATTERN.test(v)) throw new InvalidArgumentError(`${name} must be an unsigned decimal with at most 12 decimals, got "${value}"`);
  return v;
}

/**
 * `--max-slippage`: fraction in (0, 1], or `none` (no cap). Returns the literal `"none"` rather than null because
 * commander turns a parser's null into an empty string; orderParamsFromFlags maps it to null.
 */
export function parseSlippage(value: string, name = 'max-slippage'): string {
  if (value.trim().toLowerCase() === 'none') return 'none';
  const v = parseOmniDecimal(value, name);
  const d = new Decimal(v);
  if (d.lte(0) || d.gt(1)) throw new InvalidArgumentError(`${name} must be > 0 and <= 1 (e.g. 0.01 = 1%), or "none"`);
  return v;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `order_id` is a UUID (spec: `format: uuid`; anything else is refused with `invalid_path` / `invalid_query`). */
export function parseOrderId(value: string): string {
  const v = value.trim();
  if (!UUID_PATTERN.test(v)) throw new InvalidArgumentError(`order id must be a UUID, got "${value}"`);
  return v;
}

export function parseClientOrderId(value: string): string {
  if (!CLIENT_ORDER_ID_PATTERN.test(value)) throw new InvalidArgumentError('client id must be 1-36 letters, digits, "_", ":" or "-"');
  return value;
}

function parseSize(value: string): string {
  return value.trim() === 'position' ? 'position' : parseOmniDecimal(value, 'qty');
}

function parseLimit(value: string): number {
  const n = parseInteger(value, 'limit');
  if (n < 1 || n > PAGE_LIMIT_MAX) throw new InvalidArgumentError(`limit must be between 1 and ${PAGE_LIMIT_MAX}`);
  return n;
}

// ─── Order flags → params ────────────────────────────────────────────────

export interface OrderFlags {
  symbol: string;
  side: Side;
  type: VariationalPlaceOrderParams['type'];
  qty: string;
  price?: string;
  triggerPrice?: string;
  triggerBy?: TriggerBy;
  /** Fraction string, or `none` (→ null, no cap). */
  maxSlippage: string;
  reduceOnly?: boolean;
  clientId?: string;
  tp?: string;
  tpTriggerBy?: TriggerBy;
  tpMaxSlippage?: string;
  tpSize?: ChildOrderSize;
  sl?: string;
  slTriggerBy?: TriggerBy;
  slMaxSlippage?: string;
  slSize?: ChildOrderSize;
}

/**
 * CLI flags → order params.
 * - `trigger_by` is required by the API for every type but market. Limit orders must state it (`quote` = fill when the
 *   quoted price reaches the limit, as the web app's limit orders do; `mark` = trigger on the mark price). Take-profit
 *   and stop-loss, standalone or attached, default to `mark`, the documented default for TP/SL.
 * - Attached TP/SL inherit the parent's max-slippage unless overridden (bundled orders share one slippage limit).
 * - `client_order_id` is generated when not given (the docs recommend one on every order), so the order can always be
 *   looked up and a placement retried without duplicating it.
 */
export function orderParamsFromFlags(f: OrderFlags, genId: () => string = uuid): VariationalPlaceOrderParams {
  const slippage = (v: string): string | null => (v === 'none' ? null : v);
  const isMarket = f.type === 'market';
  const isTrigger = f.type === 'take_profit' || f.type === 'stop_loss';
  if (f.price !== undefined && f.type !== 'limit') throw new ActionableError(`--price is only for limit orders`, `use --trigger-price for ${f.type}`);
  if (f.triggerPrice !== undefined && !isTrigger) throw new ActionableError('--trigger-price is only for take_profit / stop_loss orders');
  if (f.type === 'limit' && f.price === undefined) throw new ActionableError('limit orders require --price');
  if (isTrigger && f.triggerPrice === undefined) throw new ActionableError(`${f.type} orders require --trigger-price`);
  if (isMarket && f.triggerBy !== undefined) throw new ActionableError('--trigger-by does not apply to market orders');
  if (f.type === 'limit' && f.triggerBy === undefined) {
    throw new ActionableError(
      'limit orders require --trigger-by mark|quote',
      'quote: fills once the quoted price reaches --price (how web-app limit orders work); mark: triggers when the mark price reaches --price',
    );
  }
  if (isMarket && f.maxSlippage === 'none') throw new ActionableError('market orders need a numeric --max-slippage (e.g. 0.01 = 1%)');
  if (isTrigger && f.reduceOnly) throw new ActionableError('take_profit / stop_loss are always reduce-only; drop --reduce-only');
  if (f.qty === 'position' && !isTrigger) throw new ActionableError('--qty position is only for take_profit / stop_loss orders');

  const parentTriggerBy = isMarket ? undefined : (f.triggerBy ?? 'mark');
  const child = (leg: 'tp' | 'sl'): ChildOrderParams | undefined => {
    const price = f[leg];
    const triggerBy = f[`${leg}TriggerBy`];
    const slip = f[`${leg}MaxSlippage`];
    const size = f[`${leg}Size`];
    if (price === undefined) {
      if (triggerBy !== undefined || slip !== undefined || size !== undefined) throw new ActionableError(`--${leg}-* options need --${leg} <trigger price>`);
      return undefined;
    }
    if (isTrigger) throw new ActionableError(`--${leg} can only be attached to market or limit orders`);
    return { triggerPrice: price, triggerBy: triggerBy ?? 'mark', maxSlippage: slippage(slip ?? f.maxSlippage), size };
  };

  return {
    type: f.type,
    symbol: f.symbol,
    side: f.side,
    size: f.qty,
    price: f.price,
    triggerPrice: f.triggerPrice,
    triggerBy: parentTriggerBy,
    maxSlippage: slippage(f.maxSlippage),
    reduceOnly: isTrigger ? undefined : f.reduceOnly ? true : undefined,
    clientOrderId: f.clientId ?? genId(),
    takeProfit: child('tp'),
    stopLoss: child('sl'),
  };
}

// ─── Clients ─────────────────────────────────────────────────────────────

function envOf(root: Command): VariationalEnv {
  const flag = root.opts().env as VariationalEnv | undefined;
  const env = flag ?? (resolveCredentials(ID, VARIATIONAL_CREDENTIALS).env as VariationalEnv | undefined) ?? 'mainnet';
  if (!VARIATIONAL_ENVS.includes(env)) {
    throw new ActionableError(`unknown env "${env}"`, `2oolkit config set ${ID} env mainnet|testnet  (or --env)`);
  }
  return env;
}

/** Legacy stats host: production only and unauthenticated, so no config is read. */
const statsClient = () => new VariationalClient();

/** Unsigned Omni API calls (raw without --private). */
const publicClient = (root: Command) => new VariationalClient({}, { env: envOf(root) });

const signedClient = (root: Command) => {
  const env = envOf(root);
  const c = requireCredentials(ID, VARIATIONAL_CREDENTIALS);
  return new VariationalClient({ apiKey: c.apiKey, apiSecret: c.apiSecret }, { env });
};

/** Known Omni refusals → a next step. */
const HINTS: Record<string, string> = {
  ip_not_allowed: 'the mainnet Omni API is in an IP-allowlisted beta; use --env testnet with a testnet key, or request access from Variational',
  unknown_key: 'keys are bound to one deployment — check --env / VARIATIONAL_ENV; a new key can take a few seconds to activate',
  invalid_signature: 'check that apiSecret is the 32-byte seed shown when the key was created',
  timestamp_out_of_window: 'sync the system clock (accepted window: 5 s behind to 1 s ahead of the server)',
  key_revoked: 'create a new API key in the Omni web app',
  key_expired: 'create a new API key in the Omni web app',
  insufficient_scope: 'this route needs a key with the "trade" scope',
  account_not_found: 'log in to Omni and make a first deposit',
  account_pending: 'the first deposit is not confirmed yet — retry shortly',
  outcome_unknown: 'the write may have succeeded: check `order get` / `order list --client-id` before retrying',
  malformed_credentials: 'apiKey must be 0x + 64 hex and apiSecret the 32-byte seed in hex',
  duplicate_client_order_id: 'an order with this client id already exists (it is in the error data) — `order list --client-id <id>`',
  replayed_request: 'this exact signed request was already received; check the first one\'s outcome before sending again',
};

/** Wrap a handler: in table mode, known ExchangeErrors gain a hint; JSON mode keeps the structured error. */
function hinted(fn: (...args: any[]) => Promise<unknown>) {
  return async (...args: any[]) => {
    const opts = (args.length >= 2 ? args[args.length - 2] : {}) as OutputOptions;
    try {
      return await fn(...args);
    } catch (err) {
      if (!isJson(opts) && err instanceof ExchangeError && typeof err.code === 'string' && HINTS[err.code]) {
        throw new ActionableError(err.message.replace(/^\[variational\] /, ''), HINTS[err.code]);
      }
      throw err;
    }
  };
}

/** Lists: JSON prints the page as returned; tables print rows and report cursors on stderr. */
function pageView<T>(opts: OutputOptions, page: Page<T>): unknown {
  if (isJson(opts)) return page;
  if (page.next) console.error(`next (older): --cursor ${page.next}`);
  if (page.prev) console.error(`prev (newer): --cursor ${page.prev}`);
  return page.results;
}

function pageParams(opts: { symbol?: string; start?: number; end?: number; limit?: number; cursor?: string }): ListPageParams {
  if (opts.start !== undefined && opts.end !== undefined && opts.end < opts.start) throw new ActionableError('--end cannot be earlier than --start');
  return { symbol: opts.symbol, start: opts.start, end: opts.end, limit: opts.limit, cursor: opts.cursor };
}

function requireListing(stats: PlatformStats, ticker: string): StatsListing {
  const l = findListing(stats, ticker);
  if (l) return l;
  const s = suggestTickers(stats, ticker);
  throw new ActionableError(`no listing "${ticker}"`, s.length ? `did you mean ${s.join(', ')}?` : '2oolkit variational market listings');
}

function byDecimalDesc<T>(get: (x: T) => string | undefined) {
  return (a: T, b: T) => new Decimal(get(b) ?? 0).cmp(new Decimal(get(a) ?? 0));
}

function positiveInteger(name: string, max = Number.MAX_SAFE_INTEGER) {
  return (v: string): number => {
    const n = parseInteger(v, name);
    if (n < 1 || n > max) throw new InvalidArgumentError(`${name} must be from 1 to ${max}`);
    return n;
  };
}

/** The longest wait a Node.js timer takes (2^31 - 1 ms), in whole seconds. */
const MAX_DURATION_S = 2_147_483;

/**
 * `stream prices`: one JSON object per line for every price until --count prices or --duration seconds (or Ctrl-C).
 * A symbol the socket does not serve is said on stderr; when none is left the command fails. Exported for tests, which
 * hand it a stream pointed at a local server.
 */
export async function streamPrices(
  stream: VariationalPriceStream,
  symbols: string[],
  opts: { count?: number; duration?: number },
  write: (line: string) => void = (line) => void process.stdout.write(line),
): Promise<void> {
  if (opts.count !== undefined && !(Number.isInteger(opts.count) && opts.count >= 1)) throw new ActionableError('--count must be a whole number from 1');
  if (opts.duration !== undefined && !(Number.isInteger(opts.duration) && opts.duration >= 1 && opts.duration <= MAX_DURATION_S)) {
    throw new ActionableError(`--duration must be a whole number of seconds from 1 to ${MAX_DURATION_S}`);
  }
  const wanted = symbols.map((s) => {
    try {
      return normalizePriceSymbol(s);
    } catch (err) {
      throw new ActionableError((err as Error).message, '2oolkit variational market listings');
    }
  });
  const left = new Set(wanted);
  let printed = 0;
  let opened = false;
  await new Promise<void>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    let done = false;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      process.removeListener('SIGINT', interrupted);
      stream.close();
      if (err) reject(err);
      else resolve();
    };
    const interrupted = () => finish();
    stream.on('price', (p) => {
      if (done) return; // frames of the same tick after the last one asked for
      write(`${JSON.stringify({ symbol: p.symbol, mark_price: p.markPrice, index_price: p.indexPrice, timestamp: p.timestamp ?? null, received_at: new Date(p.receivedAt).toISOString(), key: p.key })}\n`);
      if (++printed === opts.count) finish();
    });
    stream.on('rejected', (r) => {
      console.error(`${r.symbol}: not streamed (${r.reason})`);
      left.delete(r.symbol);
      if (left.size === 0) finish(new ActionableError('the price socket serves none of the symbols asked for', '2oolkit variational market listings'));
    });
    stream.on('state', (state, info) => {
      if (state === 'open') opened = true;
      if (state === 'reconnecting' && opened) console.error(`price socket: connection ended${info.reason ? ` (${info.reason})` : ''}, reconnecting in ${Math.ceil((info.delayMs ?? 0) / 1000)} s`);
    });
    stream.on('error', (err) => {
      if (opened) console.error(err.message); // before the first connection the failure below says it
    });
    process.once('SIGINT', interrupted);
    if (opts.duration !== undefined) timer = setTimeout(() => finish(), opts.duration * 1000);
    stream.subscribe(wanted);
    // The first connection must work; after that a dropped one is reconnected for as long as the command runs.
    stream.connect().catch((err: Error) => finish(new ActionableError(`cannot reach the price socket: ${err.message.replace(/^\[variational\] price socket: /, '')}`, `check the network; the socket is ${stream.url}`)));
  });
}

// ─── Registration ────────────────────────────────────────────────────────

export function registerVariationalCommands(cmd: Command): void {
  cmd.option('--env <env>', 'Omni API deployment: mainnet | testnet (default: config `env` or mainnet)', oneOf(VARIATIONAL_ENVS, 'env'));
  const run = (fn: (...args: any[]) => Promise<unknown>) => action(hinted(fn));

  // ── market ──
  const market = cmd
    .command('market')
    .description('Market data: public stats (no key) and signed instrument/ticker reads (API key, read scope)');

  readCommand(market, 'stats', 'Platform-wide 24h volume, TVL, open interest, market count (public)')
    .option('--v1', 'use the legacy v1 endpoint /metadata/stats (discouraged by Variational)')
    .option('--full', 'include every listing (large)')
    .action(
      run(async (opts) => {
        const c = statsClient();
        const stats = (opts.v1 ? await c.getStatsV1() : await c.getStats()) as PlatformStats;
        return opts.full ? stats : platformSummary(stats);
      }),
    );

  readCommand(market, 'listings', 'Every listing: mark price, 24h volume, OI, funding, base quote (public)')
    .option('--contract-type <type>', 'perpetual | swap', oneOf(CONTRACT_TYPES, 'contract-type'))
    .option('--sort <key>', 'volume | oi | ticker', oneOf(['volume', 'oi', 'ticker'] as const, 'sort'), 'volume')
    .option('--limit <n>', 'show only the first n rows', (v) => parseInteger(v, 'limit'))
    .action(
      run(async (opts) => {
        let rows = (await statsClient().getStats()).listings.filter((l) => !opts.contractType || l.contract_type === opts.contractType);
        if (opts.sort === 'volume') rows = rows.sort(byDecimalDesc((l) => l.volume_24h));
        else if (opts.sort === 'oi') rows = rows.sort(byDecimalDesc((l) => new Decimal(l.open_interest.long_open_interest).plus(l.open_interest.short_open_interest).toString()));
        else rows = rows.sort((a, b) => a.ticker.localeCompare(b.ticker));
        return rows.slice(0, opts.limit ?? rows.length).map(listingRow);
      }),
    );

  readCommand(market, 'listing <ticker>', 'One listing as published, e.g. BTC-PERP or XAU-SWAP (public)')
    .action(run(async (ticker: string) => requireListing(await statsClient().getStats(), ticker)));

  readCommand(market, 'funding [ticker]', 'Funding rates per interval and annualized, next funding time (public)')
    .option('--contract-type <type>', 'perpetual | swap', oneOf(CONTRACT_TYPES, 'contract-type'))
    .action(
      run(async (ticker: string | undefined, opts) => {
        const stats = await statsClient().getStats();
        if (ticker) return fundingRow(requireListing(stats, ticker));
        return stats.listings.filter((l) => !opts.contractType || l.contract_type === opts.contractType).map(fundingRow);
      }),
    );

  readCommand(market, 'quotes <ticker>', 'Indicative bid/ask at min size, $1k, $100k and $1M notional (public)')
    .action(
      run(async (ticker: string, opts) => {
        const l = requireListing(await statsClient().getStats(), ticker);
        return isJson(opts) ? { ticker: l.ticker, mark_price: l.mark_price, base_spread_bps: l.base_spread_bps, quotes: l.quotes ?? null } : quoteRows(l);
      }),
    );

  readCommand(market, 'instruments', 'Instruments and their order rules: price precision, size step, min notional (signed)')
    .action(run(async (opts) => pageView(opts, await signedClient(cmd).listInstruments())));

  readCommand(market, 'instrument <symbol>', 'One instrument, e.g. BTC-PERP (signed)')
    .action(run(async (symbol: string) => signedClient(cmd).getInstrument(symbol)));

  readCommand(market, 'tickers', 'Latest mark and index price of every instrument (signed)')
    .action(run(async (opts) => pageView(opts, await signedClient(cmd).listTickers())));

  readCommand(market, 'ticker <symbol>', 'Latest mark and index price of one instrument (signed)')
    .action(run(async (symbol: string) => signedClient(cmd).getTicker(symbol)));

  // ── stream ──
  const streams = cmd
    .command('stream')
    .description("Prices from the Omni web app's price socket, one JSON object per line (public, no key; not part of the Omni API, may change)");

  streams
    .command('prices <symbols...>')
    .description('Mark and index price of each symbol about once a second, e.g. BTC-PERP NVDA-PERP XAU-SWAP (mainnet only)')
    .option('--count <n>', 'exit after n prices', positiveInteger('count'))
    .option('--duration <sec>', 'exit after n seconds', positiveInteger('duration', MAX_DURATION_S))
    .action(
      run(async (symbols: string[], opts) => {
        if (envOf(cmd) !== 'mainnet') throw new ActionableError('the price socket has mainnet prices only', 'run it with --env mainnet');
        await streamPrices(new VariationalPriceStream(), symbols, opts);
      }),
    );

  // ── account ──
  const account = cmd.command('account').description('Account summary (API key, read scope)');

  readCommand(account, 'summary', 'Equity, unrealized PnL, margin usage; cross and per-market isolated summaries')
    .alias('balance')
    .action(run(async () => signedClient(cmd).getAccount()));

  // ── position ──
  const position = cmd.command('position').description('Open positions (API key, read scope)');

  readCommand(position, 'list', 'Open positions with margin mode, leverage and estimated liquidation price')
    .action(run(async (opts) => pageView(opts, await signedClient(cmd).listPositions())));

  readCommand(position, 'get <symbol>', 'Position on one market (zero size when flat)')
    .action(run(async (symbol: string) => signedClient(cmd).getPosition(symbol)));

  // ── order ──
  const order = cmd.command('order').description('Place, cancel and read orders and fills (writes need the trade scope)');

  writeCommand(order, 'create', 'Place a market, limit, take-profit or stop-loss order, optionally with attached TP/SL')
    .requiredOption('-s, --symbol <symbol>', 'instrument, e.g. BTC-PERP')
    .requiredOption('--side <side>', 'buy | sell', oneOf(SIDES, 'side'))
    .requiredOption('-t, --type <type>', 'market | limit | take_profit | stop_loss', oneOf(ORDER_TYPES, 'type'))
    .requiredOption('-q, --qty <size>', 'size in base units (multiple of size_step); take_profit/stop_loss also accept "position"', parseSize)
    .requiredOption('--max-slippage <fraction>', 'max fill deviation from mark, e.g. 0.01 = 1%; "none" = no cap (not on market)', (v) => parseSlippage(v))
    .option('-p, --price <price>', 'limit price in USDC (limit only)', (v) => parseOmniDecimal(v, 'price'))
    .option('--trigger-price <price>', 'trigger price in USDC (take_profit / stop_loss)', (v) => parseOmniDecimal(v, 'trigger-price'))
    .option('--trigger-by <by>', 'mark | quote: price compared with --price / --trigger-price (required for limit; take_profit/stop_loss default mark)', oneOf(TRIGGER_BY, 'trigger-by'))
    .option('--reduce-only', 'never open or increase a position (market / limit)')
    .option('--client-id <id>', 'client_order_id, 1-36 of [A-Za-z0-9_:-], never reused (default: generated UUID)', parseClientOrderId)
    .option('--tp <price>', 'attach a take-profit at this trigger price (market / limit)', (v) => parseOmniDecimal(v, 'tp'))
    .option('--tp-trigger-by <by>', 'mark | quote (default mark)', oneOf(TRIGGER_BY, 'tp-trigger-by'))
    .option('--tp-max-slippage <fraction>', 'fraction or "none" (default: --max-slippage)', (v) => parseSlippage(v, 'tp-max-slippage'))
    .option('--tp-size <size>', 'parent | position (default parent)', oneOf(CHILD_ORDER_SIZES, 'tp-size'))
    .option('--sl <price>', 'attach a stop-loss at this trigger price (market / limit)', (v) => parseOmniDecimal(v, 'sl'))
    .option('--sl-trigger-by <by>', 'mark | quote (default mark)', oneOf(TRIGGER_BY, 'sl-trigger-by'))
    .option('--sl-max-slippage <fraction>', 'fraction or "none" (default: --max-slippage)', (v) => parseSlippage(v, 'sl-max-slippage'))
    .option('--sl-size <size>', 'parent | position (default parent)', oneOf(CHILD_ORDER_SIZES, 'sl-size'))
    .action(
      run(async (opts) => {
        const body = buildPlaceOrderBody(orderParamsFromFlags(opts as OrderFlags));
        if (!confirmWrite(opts, { exchange: ID, action: 'order.create', request: body, note: '202 = accepted, not filled; check with `order get` or `order list --client-id`' })) return;
        const res = await signedClient(cmd).placeOrder(body);
        return isJson(opts) ? res : res.placed;
      }),
    );

  writeCommand(order, 'cancel', 'Cancel one order (its attached TP/SL follow)')
    .option('--order-id <uuid>', 'order id (UUID)', parseOrderId)
    .option('--client-id <id>', 'client_order_id given at placement', parseClientOrderId)
    .action(
      run(async (opts) => {
        if (!opts.orderId === !opts.clientId) throw new ActionableError('pass exactly one of --order-id or --client-id');
        const params = { orderId: opts.orderId as string | undefined, clientOrderId: opts.clientId as string | undefined };
        const query = { order_id: params.orderId, client_order_id: params.clientOrderId };
        if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel', request: { method: 'DELETE', path: '/v1/orders', query } })) return;
        return signedClient(cmd).cancelOrder(params);
      }),
    );

  writeCommand(order, 'cancel-all', 'Cancel every cancelable order, or those on one symbol')
    .option('--all', 'cancel on every instrument')
    .option('-s, --symbol <symbol>', 'cancel only on this instrument')
    .action(
      run(async (opts) => {
        if (!opts.all === !opts.symbol) throw new ActionableError('pass exactly one of --all or --symbol');
        const query = { all: opts.all ? true : undefined, symbol: opts.symbol as string | undefined };
        if (!confirmWrite(opts, { exchange: ID, action: 'order.cancel-all', request: { method: 'DELETE', path: '/v1/orders/batch', query }, note: 'orders already executing are skipped and may still fill' })) return;
        const res = await signedClient(cmd).cancelAllOrders(query);
        return isJson(opts) ? res : res.canceled;
      }),
    );

  readCommand(order, 'list', 'Queued, open and untriggered orders (or one order by --client-id, any status)')
    .option('-s, --symbol <symbol>', 'only this instrument')
    .option('--client-id <id>', 'the order with this client_order_id', parseClientOrderId)
    .action(
      run(async (opts) => {
        if (opts.symbol && opts.clientId) throw new ActionableError('--symbol and --client-id cannot be combined');
        return pageView(opts, await signedClient(cmd).listOrders({ symbol: opts.symbol, clientOrderId: opts.clientId }));
      }),
    );

  readCommand(order, 'get <orderId>', 'One order by id (UUID), whatever its status')
    .action(run(async (orderId: string) => signedClient(cmd).getOrder(parseOrderId(orderId))));

  const paged = (c: Command) =>
    c
      .option('-s, --symbol <symbol>', 'only this instrument')
      .option('--start <time>', 'from (epoch ms/s or date)', (v) => parseTime(v, 'start'))
      .option('--end <time>', 'until (epoch ms/s or date)', (v) => parseTime(v, 'end'))
      .option('--limit <n>', `rows per page, 1-${PAGE_LIMIT_MAX} (default 100)`, parseLimit)
      .option('--cursor <token>', 'next/prev token from the previous page (keep the same filters)');

  paged(readCommand(order, 'history', 'Orders in every status, newest first (paginated)'))
    .action(run(async (opts) => pageView(opts, await signedClient(cmd).listOrderHistory(pageParams(opts)))));

  paged(readCommand(order, 'fills', 'Confirmed trades incl. liquidations, newest first (paginated)'))
    .action(run(async (opts) => pageView(opts, await signedClient(cmd).listFills(pageParams(opts)))));

  // ── api ──
  const api = cmd.command('api').description('API information (signed)');

  readCommand(api, 'status', 'API availability: ok | cancel_only | maintenance')
    .action(run(async () => signedClient(cmd).getStatus()));

  readCommand(api, 'openapi', 'The deployment\'s OpenAPI 3.1 document')
    .action(run(async (opts) => {
      const doc = await signedClient(cmd).getOpenApiDocument();
      return isJson(opts) ? doc : { info: doc.info, servers: doc.servers, paths: Object.keys((doc.paths as object) ?? {}) };
    }));

  // ── raw ──
  withWrite(
    cmd
      .command('raw <method> <path>')
      .description('Call any documented endpoint: /v1/* on the Omni API, /metadata/* on the public stats host (non-GET: dry run unless --yes)'),
  )
    .option('--params <json>', 'GET/DELETE: query parameters; POST/PUT/PATCH: JSON body', (v) => parseJson(v, 'params'))
    .option('--private', 'sign the request with the API key (every /v1 route requires it)')
    .action(
      run(async (method: string, path: string, opts) => {
        const m = oneOf(['GET', 'POST', 'PUT', 'DELETE', 'PATCH'] as const, 'method')(method.toUpperCase());
        const p = path.startsWith('/') ? path : `/${path}`;
        const params = opts.params as Record<string, unknown> | undefined;
        if (params !== undefined && (typeof params !== 'object' || params === null || Array.isArray(params)) && (m === 'GET' || m === 'DELETE')) {
          throw new ActionableError('--params must be a JSON object for GET/DELETE');
        }
        if (p.startsWith('/metadata')) {
          if (m !== 'GET') throw new ActionableError('the public stats host only serves GET');
          return statsClient().publicGet(p, params as QueryParams | undefined);
        }
        const inQuery = m === 'GET' || m === 'DELETE';
        const reqOpts = { query: inQuery ? (params as QueryParams | undefined) : undefined, body: inQuery ? undefined : params, signed: !!opts.private };
        if (m !== 'GET') {
          const preview = { method: m, path: requestTarget(p), query: reqOpts.query, body: reqOpts.body, signed: reqOpts.signed };
          if (!confirmWrite(opts, { exchange: ID, action: 'raw', request: preview })) return;
        }
        const client = opts.private ? signedClient(cmd) : publicClient(cmd);
        return client.request(m as HttpMethod, p, reqOpts);
      }),
    );
}
