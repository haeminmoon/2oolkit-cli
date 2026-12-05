import { InvalidArgumentError, type Command } from 'commander';
import { action, parseInteger, parseList, parseNumber, readCommand, writeCommand } from '../../../core/cli';
import { requireCredentials } from '../../../core/config';
import { ActionableError, handleError } from '../../../core/errors';
import { isJson } from '../../../core/output';
import { BYBIT_CREDENTIALS } from '../credentials';
import {
  RFQ_PRIVATE_TOPICS,
  RFQ_PUBLIC_TRADES_TOPIC,
  type CancelRfqQuoteRequest,
  type CancelRfqRequest,
  type CreateRfqQuoteRequest,
  type CreateRfqRequest,
  type ExecuteRfqQuoteRequest,
  type RfqHedgeLeg,
  type RfqLeg,
  type RfqLegCategory,
  type RfqQuoteLeg,
} from '../rfq';
// stream.ts imports registerRfqStreams from here; runStream is only used at call time, so the cycle is safe.
import { runStream } from './stream';
import { ID, extraOpt, int, json, oneOfLower, parseSide, privateClient, send, timeOpts, withExtra } from './shared';

const LEG_CATEGORIES = ['spot', 'linear', 'option'] as const;
const TRADER_TYPES = ['quote', 'request'] as const;
const RFQ_STATUSES = ['Active', 'PendingFill', 'Canceled', 'Filled', 'Expired', 'Failed'] as const;

const collect = (v: string, prev: string[] = []) => [...prev, v];

function legCategory(v: string, where: string): RfqLegCategory {
  const c = v.toLowerCase();
  if (!(LEG_CATEGORIES as readonly string[]).includes(c)) throw new ActionableError(`${where}: category must be one of: ${LEG_CATEGORIES.join(', ')}`);
  return c as RfqLegCategory;
}

function decimalField(v: string | undefined, name: string, where: string): string {
  if (!v || !/^\d+(\.\d+)?$/.test(v)) throw new ActionableError(`${where}: ${name} must be a positive decimal, got "${v ?? ''}"`);
  return v;
}

/** `option:BTC-25JUL25-100000-C:buy:100` → RFQ leg. */
export function parseRfqLeg(spec: string): RfqLeg {
  const [category, symbol, side, qty, ...rest] = spec.split(':');
  if (!symbol || rest.length) throw new ActionableError(`--leg must be CATEGORY:SYMBOL:SIDE:QTY, got "${spec}"`);
  return { category: legCategory(category, '--leg'), symbol: symbol.toUpperCase(), side: parseSide(side ?? ''), qty: decimalField(qty, 'qty', '--leg') };
}

/** `BTCUSDT:sell:46[:121500]` → linear delta-hedge leg. */
export function parseRfqHedge(spec: string): RfqHedgeLeg {
  const [symbol, side, qty, price, ...rest] = spec.split(':');
  if (!symbol || rest.length) throw new ActionableError(`--hedge must be SYMBOL:SIDE:QTY[:PRICE], got "${spec}"`);
  return withExtra<RfqHedgeLeg>({
    category: 'linear',
    symbol: symbol.toUpperCase(),
    side: parseSide(side ?? ''),
    qty: decimalField(qty, 'qty', '--hedge'),
    price: price === undefined ? undefined : decimalField(price, 'price', '--hedge'),
  });
}

/** `linear:BTCUSDT:100000` → priced quote leg. */
export function parseRfqQuoteLeg(spec: string, flag = '--buy'): RfqQuoteLeg {
  const [category, symbol, price, ...rest] = spec.split(':');
  if (!symbol || rest.length) throw new ActionableError(`${flag} must be CATEGORY:SYMBOL:PRICE, got "${spec}"`);
  return { category: legCategory(category, flag), symbol: symbol.toUpperCase(), price: decimalField(price, 'price', flag) };
}

function jsonArray<T>(v: unknown, flag: string): T[] {
  if (!Array.isArray(v) || v.some((x) => !x || typeof x !== 'object')) throw new ActionableError(`${flag} must be a JSON array of objects`);
  return v as T[];
}

/** `rfq create` flags → POST /v5/rfq/create-rfq body. */
export function buildCreateRfqRequest(o: {
  counterparties: string[];
  leg?: string[];
  legs?: unknown;
  hedge?: string;
  clientId?: string;
  anonymous?: boolean;
  strategyType?: string;
  params?: unknown;
}): CreateRfqRequest {
  if (!o.counterparties?.length) throw new ActionableError('--counterparties needs at least one deskCode (see `rfq config`)');
  if (o.leg?.length && o.legs !== undefined) throw new ActionableError('use --leg or --legs, not both');
  const list = o.legs !== undefined ? jsonArray<RfqLeg>(o.legs, '--legs') : (o.leg ?? []).map(parseRfqLeg);
  if (!list.length) throw new ActionableError('pass at least one --leg CATEGORY:SYMBOL:SIDE:QTY (or --legs JSON)');
  if (o.clientId !== undefined && !/^[A-Za-z0-9]{1,32}$/.test(o.clientId)) throw new ActionableError('--client-id (rfqLinkId) must be 1-32 letters/digits');
  return withExtra<CreateRfqRequest>(
    {
      counterparties: o.counterparties,
      rfqLinkId: o.clientId,
      anonymous: o.anonymous || undefined,
      strategyType: o.strategyType,
      list,
      // the request example sends the hedge leg as a one-element array
      hedge: o.hedge ? [parseRfqHedge(o.hedge)] : undefined,
    },
    o.params,
  );
}

/** `rfq quote` flags → POST /v5/rfq/create-quote body. */
export function buildCreateQuoteRequest(o: {
  rfqId: string;
  buy?: string[];
  sell?: string[];
  clientId?: string;
  anonymous?: boolean;
  expireIn?: number;
  params?: unknown;
}): CreateRfqQuoteRequest {
  if (o.clientId !== undefined && !/^[A-Za-z0-9]{1,32}$/.test(o.clientId)) throw new ActionableError('--client-id (quoteLinkId) must be 1-32 letters/digits');
  if (o.expireIn !== undefined && (o.expireIn < 10 || o.expireIn > 120)) throw new ActionableError('--expire-in must be 10-120 seconds');
  const req = withExtra<CreateRfqQuoteRequest>(
    {
      rfqId: o.rfqId,
      quoteLinkId: o.clientId,
      anonymous: o.anonymous || undefined,
      expireIn: o.expireIn,
      quoteBuyList: o.buy?.length ? o.buy.map((s) => parseRfqQuoteLeg(s, '--buy')) : undefined,
      quoteSellList: o.sell?.length ? o.sell.map((s) => parseRfqQuoteLeg(s, '--sell')) : undefined,
    },
    o.params,
  );
  if (!req.quoteBuyList?.length && !req.quoteSellList?.length) throw new ActionableError('pass --buy and/or --sell CATEGORY:SYMBOL:PRICE (one per leg)');
  return req;
}

export function buildExecuteQuoteRequest(o: { rfqId: string; quoteId: string; side: 'Buy' | 'Sell'; withHedge?: boolean }): ExecuteRfqQuoteRequest {
  return withExtra<ExecuteRfqQuoteRequest>({ rfqId: o.rfqId, quoteId: o.quoteId, quoteSide: o.side, isHedge: o.withHedge || undefined });
}

export function buildCancelRfqRequest(o: { rfqId?: string; clientId?: string }): CancelRfqRequest {
  if (!o.rfqId && !o.clientId) throw new ActionableError('pass --rfq-id or --client-id (rfqLinkId)');
  return withExtra<CancelRfqRequest>({ rfqId: o.rfqId, rfqLinkId: o.clientId });
}

export function buildCancelQuoteRequest(o: { quoteId?: string; clientId?: string; rfqId?: string }): CancelRfqQuoteRequest {
  if (!o.quoteId && !o.clientId && !o.rfqId) throw new ActionableError('pass --quote-id, --client-id (quoteLinkId) or --rfq-id');
  return withExtra<CancelRfqQuoteRequest>({ quoteId: o.quoteId, quoteLinkId: o.clientId, rfqId: o.rfqId });
}

/** Table output: `list` rows (cursor on stderr); --json prints the payload verbatim. */
export function pageView(opts: any, result: any): unknown {
  if (isJson(opts) || !result || typeof result !== 'object' || !Array.isArray(result.list)) return result;
  const cursor = result.cursor || result.nextPageCursor;
  if (cursor) console.error(`next cursor: ${cursor}`);
  return result.list;
}

const traderType = (cmd: Command, def?: string) =>
  cmd.option('--trader-type <type>', `quote | request${def ? ` (default ${def})` : ''}`, oneOfLower(TRADER_TYPES, 'trader-type'));
const statusOpt = (cmd: Command, allowed: readonly string[]) =>
  cmd.option('--status <status>', allowed.join(' | '), (v: string) => {
    const hit = allowed.find((s) => s.toLowerCase() === v.toLowerCase());
    if (!hit) throw new InvalidArgumentError(`status must be one of: ${allowed.join(', ')}`);
    return hit;
  });
const pageOpts100 = (cmd: Command) =>
  cmd.option('--limit <n>', 'rows per page (1-100, default 50)', int('limit')).option('--cursor <cursor>', 'cursor from the previous page');

export function registerRfq(cmd: Command): void {
  const rfq = cmd.command('rfq').description('RFQ block trading: inquiries, quotes, execution (credentials required; every endpoint is signed)');

  readCommand(rfq, 'config', 'Own deskCode, leg/LP limits, strategy types and available quoters').action(
    action(async () => privateClient().rfq.getRfqConfig()),
  );

  extraOpt(writeCommand(rfq, 'create', 'Create an RFQ (inquiry) sent to the chosen quoters'))
    .requiredOption('--counterparties <deskCodes>', 'quoter deskCodes, comma separated (see `rfq config`)', parseList)
    .option('--leg <spec>', 'leg CATEGORY:SYMBOL:SIDE:QTY, repeatable (spot | linear | option), e.g. option:BTC-25JUL25-100000-C:buy:100', collect)
    .option('--legs <json>', 'legs as a JSON array instead of --leg: [{"category":"linear","symbol":"BTCUSDT","side":"Buy","qty":"1"}]', json('legs'))
    .option('--hedge <spec>', 'delta-hedge leg (linear) SYMBOL:SIDE:QTY[:PRICE]')
    .option('--client-id <id>', 'rfqLinkId (1-32 letters/digits)')
    .option('--anonymous', 'hide the inquirer identity (also after the trade)')
    .option('--strategy-type <type>', 'custom (default) or a combination from `rfq config` → strategyTypes')
    .action(
      action(async (opts) => {
        const req = buildCreateRfqRequest(opts);
        return send(opts, 'rfq.create', req, () => privateClient().rfq.createRfq(req));
      }),
    );

  writeCommand(rfq, 'cancel', 'Cancel an RFQ (--rfq-id or --client-id)')
    .option('--rfq-id <id>', 'rfqId (wins when both are given)')
    .option('--client-id <id>', 'rfqLinkId')
    .action(
      action(async (opts) => {
        const req = buildCancelRfqRequest(opts);
        return send(opts, 'rfq.cancel', req, () => privateClient().rfq.cancelRfq(req));
      }),
    );

  writeCommand(rfq, 'cancel-all', 'Cancel every active RFQ (the inquirer also voids their quotes)').action(
    action(async (opts) => send(opts, 'rfq.cancel-all', {}, () => privateClient().rfq.cancelAllRfqs())),
  );

  extraOpt(writeCommand(rfq, 'quote', 'Quote an RFQ (both directions in one request; at least one of --buy / --sell)'))
    .requiredOption('--rfq-id <id>', 'rfqId to quote')
    .option('--buy <spec>', 'Buy-direction leg price CATEGORY:SYMBOL:PRICE, repeatable (maker trades in the legs\' direction)', collect)
    .option('--sell <spec>', 'Sell-direction leg price CATEGORY:SYMBOL:PRICE, repeatable', collect)
    .option('--client-id <id>', 'quoteLinkId (1-32 letters/digits)')
    .option('--anonymous', 'hide the quoter identity')
    .option('--expire-in <sec>', 'quote lifetime 10-120 s (default 60)', int('expire-in'))
    .action(
      action(async (opts) => {
        const req = buildCreateQuoteRequest(opts);
        return send(opts, 'rfq.quote', req, () => privateClient().rfq.createQuote(req));
      }),
    );

  writeCommand(rfq, 'execute', 'Execute a quote on your RFQ (asynchronous: confirm with `rfq trades` / stream rfq-private)')
    .requiredOption('--rfq-id <id>', 'rfqId')
    .requiredOption('--quote-id <id>', 'quoteId')
    .requiredOption('--side <side>', 'quote side to take: buy | sell', parseSide)
    .option('--with-hedge', 'also execute the RFQ\'s hedge leg (isHedge)')
    .action(
      action(async (opts) => {
        const req = buildExecuteQuoteRequest(opts);
        return send(opts, 'rfq.execute', req, () => privateClient().rfq.executeQuote(req));
      }),
    );

  writeCommand(rfq, 'cancel-quote', 'Cancel a quote (priority --quote-id > --client-id > --rfq-id)')
    .option('--quote-id <id>', 'quoteId')
    .option('--client-id <id>', 'quoteLinkId')
    .option('--rfq-id <id>', 'rfqId (cancels your quote on it)')
    .action(
      action(async (opts) => {
        const req = buildCancelQuoteRequest(opts);
        return send(opts, 'rfq.cancel-quote', req, () => privateClient().rfq.cancelQuote(req));
      }),
    );

  writeCommand(rfq, 'cancel-all-quotes', 'Cancel every active quote').action(
    action(async (opts) => send(opts, 'rfq.cancel-all-quotes', {}, () => privateClient().rfq.cancelAllQuotes())),
  );

  writeCommand(rfq, 'accept-other-quote <rfqId>', 'Let your RFQ accept non-LP (OTC) quotes').action(
    action(async (rfqId: string, opts) => send(opts, 'rfq.accept-other-quote', { rfqId }, () => privateClient().rfq.acceptOtherQuote({ rfqId }))),
  );

  traderType(readCommand(rfq, 'realtime', 'Live RFQs sent or received (newest first)'), 'quote')
    .option('--rfq-id <id>', 'rfqId')
    .option('--client-id <id>', 'rfqLinkId (ignored for --trader-type quote)')
    .action(
      action(async (opts) => pageView(opts, await privateClient().rfq.getRfqRealtime(withExtra({ rfqId: opts.rfqId, rfqLinkId: opts.clientId, traderType: opts.traderType })))),
    );

  pageOpts100(statusOpt(traderType(readCommand(rfq, 'list', 'Historical RFQs (not real-time)'), 'quote'), ['Active', 'Canceled', 'Filled', 'Expired', 'Failed']))
    .option('--rfq-id <id>', 'rfqId')
    .option('--client-id <id>', 'rfqLinkId (last 3 months; ignored for --trader-type quote)')
    .action(
      action(async (opts) =>
        pageView(
          opts,
          await privateClient().rfq.getRfqList(
            withExtra({ rfqId: opts.rfqId, rfqLinkId: opts.clientId, traderType: opts.traderType, status: opts.status, limit: opts.limit, cursor: opts.cursor }),
          ),
        ),
      ),
    );

  pageOpts100(timeOpts(statusOpt(traderType(readCommand(rfq, 'detail-list', 'Historical RFQs with quotes and your trade legs'), 'request'), RFQ_STATUSES)))
    .option('--rfq-id <id>', 'rfqId')
    .option('--client-id <id>', 'rfqLinkId (last 3 months)')
    .action(
      action(async (opts) =>
        pageView(
          opts,
          await privateClient().rfq.getRfqDetailList(
            withExtra({
              rfqId: opts.rfqId,
              rfqLinkId: opts.clientId,
              status: opts.status,
              traderType: opts.traderType,
              startTime: opts.start,
              endTime: opts.end,
              limit: opts.limit,
              cursor: opts.cursor,
            }),
          ),
        ),
      ),
    );

  traderType(readCommand(rfq, 'quotes-realtime', 'Non-final quotes sent or received'), 'quote')
    .option('--rfq-id <id>', 'rfqId')
    .option('--quote-id <id>', 'quoteId')
    .option('--client-id <id>', 'quoteLinkId (ignored for --trader-type request)')
    .action(
      action(async (opts) =>
        pageView(opts, await privateClient().rfq.getQuoteRealtime(withExtra({ rfqId: opts.rfqId, quoteId: opts.quoteId, quoteLinkId: opts.clientId, traderType: opts.traderType }))),
      ),
    );

  pageOpts100(statusOpt(traderType(readCommand(rfq, 'quotes', 'Historical quotes'), 'quote'), RFQ_STATUSES))
    .option('--rfq-id <id>', 'rfqId')
    .option('--quote-id <id>', 'quoteId')
    .option('--client-id <id>', 'quoteLinkId (ignored for --trader-type request)')
    .action(
      action(async (opts) =>
        pageView(
          opts,
          await privateClient().rfq.getQuoteList(
            withExtra({
              rfqId: opts.rfqId,
              quoteId: opts.quoteId,
              quoteLinkId: opts.clientId,
              traderType: opts.traderType,
              status: opts.status,
              limit: opts.limit,
              cursor: opts.cursor,
            }),
          ),
        ),
      ),
    );

  pageOpts100(statusOpt(traderType(readCommand(rfq, 'trades', 'Your block trades (legs, fees, reject party)'), 'quote'), ['Filled', 'Failed']))
    .option('--rfq-id <id>', 'rfqId')
    .option('--rfq-link-id <id>', 'rfqLinkId (last 3 months)')
    .option('--quote-id <id>', 'quoteId')
    .option('--quote-link-id <id>', 'quoteLinkId (last 3 months)')
    .action(
      action(async (opts) =>
        pageView(
          opts,
          await privateClient().rfq.getTradeList(
            withExtra({
              rfqId: opts.rfqId,
              rfqLinkId: opts.rfqLinkId,
              quoteId: opts.quoteId,
              quoteLinkId: opts.quoteLinkId,
              traderType: opts.traderType,
              status: opts.status,
              limit: opts.limit,
              cursor: opts.cursor,
            }),
          ),
        ),
      ),
    );

  pageOpts100(timeOpts(readCommand(rfq, 'public-trades', 'Recent block trades of all users (signed endpoint; window ≤ 30 days)'))).action(
    action(async (opts) =>
      pageView(opts, await privateClient().rfq.getPublicTrades(withExtra({ startTime: opts.start, endTime: opts.end, limit: opts.limit, cursor: opts.cursor }))),
    ),
  );
}

// ─── WebSocket ────────────────────────────────────────────────────────

/** Same contract as commands/stream.ts: NDJSON until --count / --duration / Ctrl-C. */
export function wsCommand(parent: Command, nameAndArgs: string, description: string): Command {
  return parent
    .command(nameAndArgs)
    .description(`${description} (NDJSON)`)
    .option('--count <n>', 'exit after n messages', (v) => parseInteger(v, 'count'))
    .option('--duration <sec>', 'exit after n seconds', (v) => parseNumber(v, 'duration'))
    .option('-o, --output <format>', 'json (output is always NDJSON; also makes errors JSON)')
    .option('--json', 'shorthand for -o json');
}

export function wsAction(fn: (...args: any[]) => Promise<void>) {
  return async (...args: any[]) => {
    const opts = (args.length >= 2 ? args[args.length - 2] : {}) as { output?: string; json?: boolean };
    try {
      await fn(...args);
    } catch (err) {
      handleError(err, { json: isJson(opts) });
    }
  };
}

/** Private topic list for `stream rfq-private` (defaults to all three RFQ topics). */
export function rfqPrivateTopics(topics?: string): string[] {
  const list = topics ? parseList(topics) : [...RFQ_PRIVATE_TOPICS];
  for (const t of list) {
    if (!(RFQ_PRIVATE_TOPICS as readonly string[]).includes(t)) throw new ActionableError(`topic must be one of: ${RFQ_PRIVATE_TOPICS.join(', ')}`);
  }
  return list;
}

/** RFQ WebSocket commands, registered under the `stream` group by commands/stream.ts. */
export function registerRfqStreams(stream: Command): void {
  wsCommand(stream, 'rfq-trades', 'RFQ public block trades (rfq.open.public.trades)').action(
    wsAction(async (opts) => {
      return runStream(opts, 'rfq', [RFQ_PUBLIC_TRADES_TOPIC]);
    }),
  );

  wsCommand(stream, 'rfq-private [topics]', `Your RFQs / quotes / block trades: ${RFQ_PRIVATE_TOPICS.join(', ')} (default all; credentials)`).action(
    wsAction(async (topics: string | undefined, opts) => {
      const list = rfqPrivateTopics(topics);
      const c = requireCredentials(ID, BYBIT_CREDENTIALS);
      return runStream(opts, 'private', list, undefined, { apiKey: c.apiKey, secretKey: c.secretKey });
    }),
  );
}

