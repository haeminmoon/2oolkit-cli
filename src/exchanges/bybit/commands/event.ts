import { InvalidArgumentError, type Command } from 'commander';
import { action, parseInteger, parseList, readCommand, writeCommand } from '../../../core/cli';
import { requireCredentials } from '../../../core/config';
import { ActionableError } from '../../../core/errors';
import { isJson } from '../../../core/output';
import { BYBIT_CREDENTIALS } from '../credentials';
import {
  EVENT_PRIVATE_TOPICS,
  applyEventOrderbookPush,
  eventOrderbookTopic,
  eventPublicTradeTopic,
  getEventOrderbookLevels,
  type CancelEventQuoteRequest,
  type EventLocalOrderbook,
  type EventOrderbookPush,
  type SubmitEventQuoteRequest,
} from '../event';
import { pageView, wsAction, wsCommand } from './rfq';
// stream.ts imports registerEventStreams from here; runStream is only used at call time, so the cycle is safe.
import { runStream } from './stream';
import { ID, dec, extraOpt, int, privateClient, publicClient, send, timeOpts, withExtra } from './shared';

const STATUSES = ['PreLaunch', 'Trading', 'Delivering', 'Closed'] as const;

/** `event quote` flags → POST /v5/event/quotes body. */
export function buildEventQuoteRequest(o: { symbol: string; clientId: string; payoutRatio: string; amount: string; cancelAfterMs?: number; params?: unknown }): SubmitEventQuoteRequest {
  if (o.cancelAfterMs !== undefined && o.cancelAfterMs < 0) throw new ActionableError('--cancel-after-ms must be ≥ 0 (0 = the instrument quoteMaxValidMs)');
  return withExtra<SubmitEventQuoteRequest>(
    {
      symbol: o.symbol.toUpperCase(),
      orderLinkId: o.clientId,
      grossPayoutRatio: o.payoutRatio,
      amount: o.amount,
      cancelAfterMs: o.cancelAfterMs,
    },
    o.params,
  );
}

export function buildEventCancelRequest(o: { orderId?: string; clientId?: string }): CancelEventQuoteRequest {
  if (!o.orderId && !o.clientId) throw new ActionableError('pass --order-id or --client-id');
  return withExtra<CancelEventQuoteRequest>({ orderId: o.orderId, orderLinkId: o.clientId });
}

/** REST orderbook → rows for table output (JSON keeps the native `r` arrays). */
function orderbookView(opts: any, res: { r?: [string, string][] }) {
  if (isJson(opts)) return res;
  return (res.r ?? []).map(([payoutRatio, orderValue]) => ({ payoutRatio, orderValue }));
}

const pageOpts = (cmd: Command, max: number, def: number) =>
  cmd.option('--limit <n>', `rows per page (1-${max}, default ${def})`, int('limit')).option('--cursor <cursor>', 'cursor from the previous page');

export function registerEvent(cmd: Command): void {
  const event = cmd.command('event').description('Event Contract trading (market makers only; market data is public)');

  pageOpts(readCommand(event, 'instruments [symbol]', 'Event Contract instruments: type, bounds, fee rules, quote limits (public)'), 100, 50)
    .option('--status <status>', STATUSES.join(' | '), (v: string) => {
      const hit = STATUSES.find((s) => s.toLowerCase() === v.toLowerCase());
      if (!hit) throw new InvalidArgumentError(`status must be one of: ${STATUSES.join(', ')}`);
      return hit;
    })
    .action(
      action(async (symbol: string | undefined, opts) =>
        pageView(opts, await publicClient().event.getInstrumentsInfo(withExtra({ symbol: symbol?.toUpperCase(), status: opts.status, limit: opts.limit, cursor: opts.cursor }))),
      ),
    );

  readCommand(event, 'orderbook <symbol>', '25-level payout-ratio order book (public)').action(
    action(async (symbol: string, opts) => orderbookView(opts, await publicClient().event.getOrderbook({ symbol: symbol.toUpperCase() }))),
  );

  extraOpt(writeCommand(event, 'quote', 'Submit a payout-ratio quote (makers only)'))
    .requiredOption('-s, --symbol <symbol>', 'symbol, e.g. ETHUSDT-28AUG26-2450-2570-OUT')
    .requiredOption('--client-id <id>', 'orderLinkId (required by the API)')
    .requiredOption('--payout-ratio <ratio>', 'gross payout ratio', dec('payout-ratio'))
    .requiredOption('--amount <amount>', 'quote amount in the settle coin', dec('amount'))
    .option('--cancel-after-ms <ms>', 'auto-cancel after n ms (0 = instrument quoteMaxValidMs)', int('cancel-after-ms'))
    .action(
      action(async (opts) => {
        const req = buildEventQuoteRequest(opts);
        return send(opts, 'event.quote', req, () => privateClient().event.submitQuote(req));
      }),
    );

  writeCommand(event, 'cancel', 'Cancel one quote (--order-id or --client-id)')
    .option('--order-id <id>', 'orderId')
    .option('--client-id <id>', 'orderLinkId')
    .action(
      action(async (opts) => {
        const req = buildEventCancelRequest(opts);
        return send(opts, 'event.cancel', req, () => privateClient().event.cancelQuote(req));
      }),
    );

  writeCommand(event, 'cancel-all', 'Cancel every active quote of a symbol')
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .action(
      action(async (opts) => {
        const req = { symbol: opts.symbol.toUpperCase() };
        return send(opts, 'event.cancel-all', req, () => privateClient().event.cancelAllQuotes(req));
      }),
    );

  pageOpts(readCommand(event, 'open', 'Unfilled / partially filled orders'), 50, 20)
    .option('-s, --symbol <symbol>', 'symbol')
    .option('--order-id <id>', 'orderId (wins over --client-id)')
    .option('--client-id <id>', 'orderLinkId')
    .action(
      action(async (opts) =>
        pageView(
          opts,
          await privateClient().event.getOpenOrders(
            withExtra({ symbol: opts.symbol?.toUpperCase(), orderId: opts.orderId, orderLinkId: opts.clientId, limit: opts.limit, cursor: opts.cursor }),
          ),
        ),
      ),
    );

  pageOpts(timeOpts(readCommand(event, 'history', 'Order history (2 years; default last 7 days)')), 100, 50)
    .option('-s, --symbol <symbol>', 'symbol')
    .option('--order-id <id>', 'orderId')
    .option('--client-id <id>', 'orderLinkId')
    .action(
      action(async (opts) =>
        pageView(
          opts,
          await privateClient().event.getOrderHistory(
            withExtra({
              symbol: opts.symbol?.toUpperCase(),
              orderId: opts.orderId,
              orderLinkId: opts.clientId,
              startTime: opts.start,
              endTime: opts.end,
              limit: opts.limit,
              cursor: opts.cursor,
            }),
          ),
        ),
      ),
    );

  pageOpts(timeOpts(readCommand(event, 'executions', 'Executions of a symbol (2 years; default last 7 days)')), 100, 50)
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .option('--order-id <id>', 'orderId')
    .option('--client-id <id>', 'orderLinkId')
    .action(
      action(async (opts) =>
        pageView(
          opts,
          await privateClient().event.getExecutions(
            withExtra({
              symbol: opts.symbol.toUpperCase(),
              orderId: opts.orderId,
              orderLinkId: opts.clientId,
              startTime: opts.start,
              endTime: opts.end,
              limit: opts.limit,
              cursor: opts.cursor,
            }),
          ),
        ),
      ),
    );

  pageOpts(readCommand(event, 'positions', 'Real-time positions (all when no filter)'), 50, 20)
    .option('-s, --symbol <symbol>', 'symbol')
    .option('--base-coin <coin>', 'base coin, e.g. BTC')
    .option('--settle-coin <coin>', 'settle coin, e.g. USDT')
    .action(
      action(async (opts) =>
        pageView(
          opts,
          await privateClient().event.getPositions(
            withExtra({
              symbol: opts.symbol?.toUpperCase(),
              baseCoin: opts.baseCoin?.toUpperCase(),
              settleCoin: opts.settleCoin?.toUpperCase(),
              limit: opts.limit,
              cursor: opts.cursor,
            }),
          ),
        ),
      ),
    );

  pageOpts(timeOpts(readCommand(event, 'settlements', 'Settlement records of a symbol (2 years; default last 7 days)')), 100, 50)
    .requiredOption('-s, --symbol <symbol>', 'symbol')
    .option('--order-id <id>', 'orderId')
    .action(
      action(async (opts) =>
        pageView(
          opts,
          await privateClient().event.getSettlements(
            withExtra({ symbol: opts.symbol.toUpperCase(), orderId: opts.orderId, startTime: opts.start, endTime: opts.end, limit: opts.limit, cursor: opts.cursor }),
          ),
        ),
      ),
    );
}

/** Local payout-ratio book view: prints the top levels after every push. */
export function eventBookHandler(levels: number) {
  let book: EventLocalOrderbook | undefined;
  return (msg: EventOrderbookPush, emit: (o: unknown) => void) => {
    book = applyEventOrderbookPush(book, msg);
    if (book) emit({ topic: msg.topic, ts: book.ts, u: book.u, seq: book.seq, levels: getEventOrderbookLevels(book, levels) });
  };
}

/** Private topic list for `stream event-private` (defaults to the three event-only topics). */
export function eventPrivateTopics(topics?: string): string[] {
  const allowed = [...EVENT_PRIVATE_TOPICS, 'order', 'execution'];
  const list = topics ? parseList(topics) : [...EVENT_PRIVATE_TOPICS];
  for (const t of list) if (!allowed.includes(t)) throw new ActionableError(`topic must be one of: ${allowed.join(', ')}`);
  return list;
}

/** Event Contract WebSocket commands, registered under the `stream` group by commands/stream.ts. */
export function registerEventStreams(stream: Command): void {
  wsCommand(stream, 'event-orderbook <symbol>', 'Event Contract 25-level payout-ratio book (orderbook.25.{symbol})')
    .option('--book', 'maintain a local book and print the top levels per update')
    .option('--levels <n>', 'levels with --book', (v) => parseInteger(v, 'levels'), 25)
    .action(
      wsAction(async (symbol: string, opts) => runStream(opts, 'event', [eventOrderbookTopic(symbol)], opts.book ? (eventBookHandler(opts.levels) as any) : undefined)),
    );

  wsCommand(stream, 'event-trades <symbol>', 'Event Contract public trades (publicTrade.{symbol})').action(
    wsAction(async (symbol: string, opts) => runStream(opts, 'event', [eventPublicTradeTopic(symbol)])),
  );

  wsCommand(stream, 'event-private [topics]', `Event Contract orders / executions / positions: ${EVENT_PRIVATE_TOPICS.join(', ')} (default; credentials)`).action(
    wsAction(async (topics: string | undefined, opts) => {
      const list = eventPrivateTopics(topics);
      const c = requireCredentials(ID, BYBIT_CREDENTIALS);
      return runStream(opts, 'private', list, undefined, { apiKey: c.apiKey, secretKey: c.secretKey });
    }),
  );
}
