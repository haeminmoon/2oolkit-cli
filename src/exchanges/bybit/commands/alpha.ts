import { Argument, InvalidArgumentError, type Command } from 'commander';
import { action, parseList, parseTime, readCommand, writeCommand } from '../../../core/cli';
import { ActionableError } from '../../../core/errors';
import type {
  AlphaQuoteMode,
  AlphaTokenRef,
  AlphaTradeExecuteRequest,
  AlphaTradeOrderListRequest,
  AlphaTradeQuoteRequest,
  AlphaTradeType,
  PredictionBuyRequest,
  PredictionOrderEstimateRequest,
  PredictionSellRequest,
  PredictionSide,
} from '../alpha';
import { dec, extraOpt, int, json, privateClient, send, withExtra } from './shared';

// ─── Parsers ──────────────────────────────────────────────────────────

function choice<T>(map: Record<string, T>, name: string): (value: string) => T {
  return (value: string) => {
    const v = map[value.toLowerCase()];
    if (v === undefined) throw new InvalidArgumentError(`${name} must be one of: ${Object.keys(map).join(', ')}`);
    return v;
  };
}

export const parseTradeType = choice<AlphaTradeType>({ purchase: 1, buy: 1, redeem: 2, sell: 2, '1': 1, '2': 2 }, 'type');
export const parseQuoteMode = choice<AlphaQuoteMode>({ auto: 0, price: 1, 'success-rate': 2, '0': 0, '1': 1, '2': 2 }, 'quote-mode');
export const parsePredictionSide = choice<PredictionSide>({ buy: 1, yes: 1, sell: 2, no: 2, '1': 1, '2': 2 }, 'side');
export const parseOrderTypeFok = choice<1>({ fok: 1, '1': 1 }, 'order-type');
export const parseOrderListType = choice<0 | 1 | 2>({ all: 0, purchase: 1, redeem: 2, '0': 0, '1': 1, '2': 2 }, 'type');
export const parseTokenTag = choice<0 | 1 | 2>({ all: 0, new: 1, hot: 2, '0': 0, '1': 1, '2': 2 }, 'tag');
const parseEventType = choice<1>({ fifa_2026: 1, fifa2026: 1, '1': 1 }, 'event-type');
const parsePredStatus = choice<1 | 2 | 3 | 4 | 5>({ pending: 1, filled: 2, partially_filled: 3, cancelled: 4, rejected: 5, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5 }, 'status');
const parsePositionResult = choice<1 | 2 | 3>({ win: 1, lose: 2, manual_close: 3, '1': 1, '2': 2, '3': 3 }, 'result');
const parseMatchStatus = choice<1 | 2 | 3>({ live: 1, upcoming: 2, ended: 3, '1': 1, '2': 2, '3': 3 }, 'status');
const parseMarketType = choice<1 | 2>({ binary: 1, multi: 2, '1': 1, '2': 2 }, 'market-type');
const parseSortBy = choice<'volume' | 'liquidity' | 'endDate'>({ volume: 'volume', liquidity: 'liquidity', enddate: 'endDate' }, 'sort-by');
const PRICE_INTERVALS = ['1H', '6H', '1D', '1W', '1M', 'ALL'] as const;
const STAGE_CODES = ['Groups', 'R32', 'R16', 'QF', 'SF', 'Final'] as const;

/** `1,2` or `processing,success,failed` → trade order statuses. */
export function parseTradeOrderStatuses(value: string): (1 | 2 | 3)[] {
  const map: Record<string, 1 | 2 | 3> = { processing: 1, success: 2, failed: 3, '1': 1, '2': 2, '3': 3 };
  return parseList(value).map((s) => {
    const v = map[s.toLowerCase()];
    if (v === undefined) throw new InvalidArgumentError('status must be one of: processing, success, failed (comma separated)');
    return v;
  });
}

/** `ETH:0xabc,SOL:So111…` → `[{chainCode, tokenAddress}]` (≤ 20). */
export function parseTokenRefs(value: string): AlphaTokenRef[] {
  const refs = parseList(value).map((entry) => {
    const i = entry.indexOf(':');
    if (i <= 0 || i === entry.length - 1) throw new InvalidArgumentError(`tokens entries must be CHAIN:ADDRESS, got "${entry}"`);
    return { chainCode: entry.slice(0, i).toUpperCase(), tokenAddress: entry.slice(i + 1) };
  });
  if (!refs.length || refs.length > 20) throw new InvalidArgumentError('tokens takes 1-20 CHAIN:ADDRESS entries');
  return refs;
}

function idList(value: string): string[] {
  const ids = parseList(value);
  if (!ids.length || ids.length > 20) throw new InvalidArgumentError('token ids takes 1-20 comma separated ids');
  return ids;
}

// ─── Builders (exported for tests) ────────────────────────────────────

export function buildTradeQuote(o: { type: AlphaTradeType; from: string; amount: string; to: string; quoteMode?: AlphaQuoteMode }): AlphaTradeQuoteRequest {
  return withExtra<AlphaTradeQuoteRequest>({ tradeType: o.type, fromTokenCode: o.from, fromTokenAmount: o.amount, toTokenCode: o.to, quoteMode: o.quoteMode });
}

/**
 * `alpha trade purchase|redeem` flags → execution body. `--quote` takes the /quote `result` JSON and fills
 * fromTokenCode, fromTokenAmount, toTokenCode, quoteData, gas, quoteMode and correctingCode from it
 * (explicit flags win). `--slippage` (your tolerance) is always required.
 */
export function buildTradeExecute(o: {
  quote?: unknown;
  from?: string;
  amount?: string;
  to?: string;
  slippage: string;
  quoteData?: string;
  gas?: string;
  quoteMode?: AlphaQuoteMode;
  correctingCode?: string;
  tenant?: string;
}): AlphaTradeExecuteRequest {
  if (o.quote !== undefined && (!o.quote || typeof o.quote !== 'object' || Array.isArray(o.quote))) throw new ActionableError('--quote must be the /quote result JSON object');
  const q = (o.quote ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : String(v));
  const req = withExtra<AlphaTradeExecuteRequest>({
    fromTokenCode: o.from ?? str(q.fromTokenCode)!,
    fromTokenAmount: o.amount ?? str(q.fromTokenAmount)!,
    toTokenCode: o.to ?? str(q.toTokenCode)!,
    slippage: o.slippage,
    quoteData: o.quoteData ?? str(q.quoteData)!,
    gas: o.gas ?? str(q.gas)!,
    quoteMode: o.quoteMode ?? (q.quoteMode === undefined ? undefined : (Number(q.quoteMode) as AlphaQuoteMode))!,
    correctingCode: o.correctingCode ?? str(q.correctingCode)!,
    tenant: o.tenant,
  });
  const missing = (
    [
      ['fromTokenCode', '--from'],
      ['fromTokenAmount', '--amount'],
      ['toTokenCode', '--to'],
      ['quoteData', '--quote-data'],
      ['gas', '--gas'],
      ['quoteMode', '--quote-mode'],
      ['correctingCode', '--correcting-code'],
    ] as const
  ).filter(([k]) => req[k] === undefined);
  if (missing.length) throw new ActionableError(`missing ${missing.map(([, f]) => f).join(', ')} (or pass --quote with the /quote result)`);
  return req;
}

export function buildTradeOrderList(o: {
  limit?: number;
  page?: number;
  type?: 0 | 1 | 2;
  tokenCode?: string;
  status?: (1 | 2 | 3)[];
  days?: number;
  direction?: 'prev' | 'next';
}): AlphaTradeOrderListRequest {
  return withExtra<AlphaTradeOrderListRequest>({
    limit: o.limit ?? 20,
    pageIndex: o.page ?? 1,
    tradeType: o.type,
    tokenCode: o.tokenCode,
    orderStatus: o.status,
    days: o.days,
    direction: o.direction,
  });
}

export function buildPredictionEstimate(o: { tokenId: string; side: PredictionSide; eventId: string; amount: string; orderType?: 1; payToken?: string }): PredictionOrderEstimateRequest {
  return withExtra<PredictionOrderEstimateRequest>({
    tokenId: o.tokenId,
    side: o.side,
    eventId: o.eventId,
    amount: o.amount,
    orderType: o.orderType ?? 1,
    payTokenCode: o.payToken ?? (o.side === 1 ? 'USDC' : undefined),
  });
}

export function buildPredictionBuy(o: { tokenId: string; eventId: string; amount: string; slippage: string; orderType?: 1; payToken?: string }): PredictionBuyRequest {
  return { tokenId: o.tokenId, amount: o.amount, payTokenCode: o.payToken ?? 'USDC', orderType: o.orderType ?? 1, slippage: o.slippage, eventId: o.eventId };
}

export function buildPredictionSell(o: { tokenId: string; eventId: string; size: string; slippage: string; orderType?: 1; toToken?: string }): PredictionSellRequest {
  return withExtra<PredictionSellRequest>({ tokenId: o.tokenId, size: o.size, orderType: o.orderType ?? 1, slippage: o.slippage, eventId: o.eventId, toTokenCode: o.toToken });
}

// ─── Commands ─────────────────────────────────────────────────────────

function pageFlags(cmd: Command): Command {
  return cmd.option('--limit <n>', 'records per page', int('limit')).option('--page <n>', 'page number from 1 (pageIndex)', int('page'));
}

function executeFlags(cmd: Command): Command {
  return cmd
    .requiredOption('--slippage <ratio>', 'max slippage as a decimal ("0.01" = 1%)', dec('slippage'))
    .option('--quote <json>', 'the /quote result JSON (fills the token codes, amount, quoteData, gas, quoteMode, correctingCode)', json('quote'))
    .option('--from <code>', 'source token code (must match the quote)')
    .option('--amount <amount>', 'source amount (must match the quote)', dec('amount'))
    .option('--to <code>', 'target token code (must match the quote)')
    .option('--quote-data <data>', 'quoteData from the quote, verbatim')
    .option('--gas <gas>', 'gas from the quote, verbatim')
    .option('--quote-mode <mode>', 'auto | price | success-rate (must match the quote)', parseQuoteMode)
    .option('--correcting-code <code>', 'correctingCode from the quote, verbatim')
    .option('--tenant <tenant>', 'tenant identifier');
}

export function registerAlpha(cmd: Command): void {
  const alpha = cmd.command('alpha').description('Web3 (Bybit Alpha): on-chain token trading and prediction markets (credentials required)');

  // ── trade ──
  const trade = alpha.command('trade').description('On-chain token trading (quote → purchase / redeem → orders)');
  readCommand(trade, 'assets', 'On-chain token holdings').action(action(async () => privateClient().alpha.getAssetList()));
  readCommand(trade, 'asset <chainCode> <tokenAddress>', 'One holding with PnL and cost basis').action(
    action(async (chainCode: string, tokenAddress: string) => privateClient().alpha.getAssetDetail({ chainCode: chainCode.toUpperCase(), tokenAddress })),
  );
  readCommand(trade, 'tokens', 'Tradable on-chain tokens (DEX_<id> codes)')
    .option('--tag <tag>', 'all | new | hot', parseTokenTag)
    .action(action(async (opts) => privateClient().alpha.getBizTokenList(withExtra({ tokenTag: opts.tag }))));
  readCommand(trade, 'token <chainCode> <tokenAddress>', 'Token details and risk flags').action(
    action(async (chainCode: string, tokenAddress: string) => privateClient().alpha.getBizTokenDetails({ chainCode: chainCode.toUpperCase(), tokenAddress })),
  );
  readCommand(trade, 'prices', 'Prices, 24h change, volume of up to 20 tokens')
    .requiredOption('--tokens <list>', 'CHAIN:ADDRESS,… (≤ 20)', parseTokenRefs)
    .action(action(async (opts) => privateClient().alpha.getBizTokenPriceList({ tokenAddressInfo: opts.tokens })));
  readCommand(trade, 'pay-tokens <chainCode> <tokenAddress>', 'Payment tokens (CEX_<id> codes) for a token').action(
    action(async (chainCode: string, tokenAddress: string) => privateClient().alpha.getTradePayTokenList({ chainCode: chainCode.toUpperCase(), tokenAddress })),
  );
  pageFlags(readCommand(trade, 'orders', 'Trade orders (≤ 90 days, newest first)'))
    .option('-t, --type <type>', 'all | purchase | redeem', parseOrderListType)
    .option('--token-code <code>', 'token code filter')
    .option('--status <list>', 'processing,success,failed', parseTradeOrderStatuses)
    .option('--days <n>', 'last N days (0-90)', int('days'))
    .option('--direction <dir>', 'prev | next', choice<'prev' | 'next'>({ prev: 'prev', next: 'next' }, 'direction'))
    .action(action(async (opts) => privateClient().alpha.getTradeOrderList(buildTradeOrderList(opts))));
  readCommand(trade, 'quote', 'Price a purchase or redeem (prices only; nothing is reserved)')
    .requiredOption('-t, --type <type>', 'purchase | redeem', parseTradeType)
    .requiredOption('--from <code>', 'source token code: CEX_<id> (purchase) or DEX_<id> (redeem)')
    .requiredOption('--amount <amount>', 'amount of the source token', dec('amount'))
    .requiredOption('--to <code>', 'target token code')
    .option('--quote-mode <mode>', 'auto (default) | price | success-rate', parseQuoteMode)
    .action(action(async (opts) => privateClient().alpha.getTradeQuote(buildTradeQuote(opts))));
  executeFlags(writeCommand(trade, 'purchase', 'Buy an on-chain token with a quote')).action(
    action(async (opts) => {
      const req = buildTradeExecute(opts);
      return send(opts, 'alpha.trade.purchase', req, () => privateClient().alpha.purchase(req), 'acknowledgment only — check `alpha trade orders`');
    }),
  );
  executeFlags(writeCommand(trade, 'redeem', 'Sell an on-chain token with a quote')).action(
    action(async (opts) => {
      const req = buildTradeExecute(opts);
      return send(opts, 'alpha.trade.redeem', req, () => privateClient().alpha.redeem(req), 'acknowledgment only — check `alpha trade orders`');
    }),
  );

  // ── prediction ──
  const pred = alpha.command('prediction').description('Prediction markets (engine status → event → estimate → buy / sell)');
  readCommand(pred, 'engine-status', 'Matching engine availability').action(action(async () => privateClient().alpha.getPredictionEngineStatus()));
  readCommand(pred, 'pay-tokens', 'Payment tokens (phase 1: USDC)').action(action(async () => privateClient().alpha.getPredictionPayTokenList()));
  readCommand(pred, 'event [eventId]', 'Event detail: outcome markets, tokenIds, prices')
    .option('--slug <slug>', 'event slug (wins over eventId)')
    .option('--more-markets', 'include markets of related sub-events')
    .action(
      action(async (eventId: string | undefined, opts) => {
        if (!eventId && !opts.slug) throw new ActionableError('pass <eventId> or --slug');
        return privateClient().alpha.getPredictionEventDetail(withExtra({ eventId, slug: opts.slug, hasMoreMarkets: opts.moreMarkets || undefined }));
      }),
    );
  pageFlags(readCommand(pred, 'markets <eventId>', 'Outcome markets of an event'))
    .option('--sort-by <field>', 'volume | liquidity | endDate', parseSortBy)
    .option('--market-type <type>', 'binary | multi', parseMarketType)
    .action(
      action(async (eventId: string, opts) =>
        privateClient().alpha.getPredictionSideMarketList(withExtra({ eventId, sortBy: opts.sortBy, marketType: opts.marketType, limit: opts.limit, pageIndex: opts.page })),
      ),
    );
  readCommand(pred, 'order-book <tokenIds>', 'Order book of up to 20 outcome tokens (comma separated)').action(
    action(async (ids: string) => privateClient().alpha.getPredictionOrderBook({ tokenIds: idList(ids) })),
  );
  readCommand(pred, 'price <tokenIds>', 'Best bid/ask of up to 20 outcome tokens (comma separated)').action(
    action(async (ids: string) => privateClient().alpha.getPredictionTokenPrice({ tokenIds: idList(ids) })),
  );
  readCommand(pred, 'price-history', 'OHLC of an outcome token')
    .addArgument(new Argument('<tokenId>', 'outcome token id'))
    .addArgument(new Argument('<interval>', 'candle interval').choices(PRICE_INTERVALS))
    .action(action(async (tokenId: string, interval: (typeof PRICE_INTERVALS)[number]) => privateClient().alpha.getPredictionPriceHistory({ tokenId, interval })));
  readCommand(pred, 'estimate', 'Preview cost / receive / fee of a buy or sell (places nothing)')
    .requiredOption('--token-id <id>', 'outcome token id')
    .requiredOption('--event-id <id>', 'event id')
    .requiredOption('--side <side>', 'buy | sell', parsePredictionSide)
    .requiredOption('--amount <amount>', 'buy: USDC to invest; sell: shares', dec('amount'))
    .option('--order-type <type>', 'fok (phase 1 only, default)', parseOrderTypeFok)
    .option('--pay-token <code>', 'payment token for buys (default USDC)')
    .action(action(async (opts) => privateClient().alpha.getPredictionOrderEstimate(buildPredictionEstimate(opts))));
  extraOpt(writeCommand(pred, 'buy', 'FOK buy of outcome shares paying USDC (run `estimate` first)'))
    .requiredOption('--token-id <id>', 'outcome token id')
    .requiredOption('--event-id <id>', 'event id')
    .requiredOption('--amount <amount>', 'USDC to invest', dec('amount'))
    .requiredOption('--slippage <ratio>', 'max price slippage ("0.05" = 5%)', dec('slippage'))
    .option('--order-type <type>', 'fok (phase 1 only, default)', parseOrderTypeFok)
    .option('--pay-token <code>', 'payment token (default USDC)')
    .action(
      action(async (opts) => {
        const req = withExtra(buildPredictionBuy(opts), opts.params);
        return send(opts, 'alpha.prediction.buy', req, () => privateClient().alpha.predictionBuy(req), 'acknowledgment only — check `alpha prediction orders`');
      }),
    );
  extraOpt(writeCommand(pred, 'sell', 'FOK sell of outcome shares (run `estimate` first)'))
    .requiredOption('--token-id <id>', 'outcome token id')
    .requiredOption('--event-id <id>', 'event id')
    .requiredOption('-q, --qty <shares>', 'shares to sell (size)', dec('qty'))
    .requiredOption('--slippage <ratio>', 'max price slippage ("0.05" = 5%)', dec('slippage'))
    .option('--order-type <type>', 'fok (phase 1 only, default)', parseOrderTypeFok)
    .option('--to-token <code>', 'token received (phase 1: USDC)')
    .action(
      action(async (opts) => {
        const req = withExtra(buildPredictionSell({ ...opts, size: opts.qty }), opts.params);
        return send(opts, 'alpha.prediction.sell', req, () => privateClient().alpha.predictionSell(req), 'acknowledgment only — check `alpha prediction orders`');
      }),
    );
  pageFlags(readCommand(pred, 'orders', 'Prediction order history'))
    .option('--status <status>', 'pending | filled | partially_filled | cancelled | rejected', parsePredStatus)
    .option('--token-id <id>', 'outcome token id')
    .option('--event-id <id>', 'event id')
    .option('--side <side>', 'buy | sell', parsePredictionSide)
    .option('--days <n>', 'look back N days (≤ 90)', int('days'))
    .action(
      action(async (opts) =>
        privateClient().alpha.getPredictionOrderList(
          withExtra({ status: opts.status, tokenId: opts.tokenId, eventId: opts.eventId, side: opts.side, days: opts.days, limit: opts.limit, pageIndex: opts.page }),
        ),
      ),
    );
  pageFlags(readCommand(pred, 'positions', 'Open prediction positions'))
    .option('--token-id <id>', 'outcome token id')
    .option('--event-id <id>', 'event id')
    .action(
      action(async (opts) =>
        privateClient().alpha.getPredictionPositionList(withExtra({ tokenId: opts.tokenId, eventId: opts.eventId, limit: opts.limit, pageIndex: opts.page })),
      ),
    );
  pageFlags(readCommand(pred, 'position-history', 'Closed prediction positions'))
    .option('--token-id <id>', 'outcome token id')
    .option('--event-id <id>', 'event id')
    .option('--result <result>', 'win | lose | manual_close', parsePositionResult)
    .option('--days <n>', 'look back N days (≤ 90)', int('days'))
    .action(
      action(async (opts) =>
        privateClient().alpha.getPredictionPositionHistory(
          withExtra({ tokenId: opts.tokenId, eventId: opts.eventId, result: opts.result, days: opts.days, limit: opts.limit, pageIndex: opts.page }),
        ),
      ),
    );
  readCommand(pred, 'portfolio', 'Portfolio summary: invested, current value, P&L')
    .option('--event-type <type>', 'fifa_2026', parseEventType)
    .action(action(async (opts) => privateClient().alpha.getPredictionPortfolioSummary(withExtra({ eventType: opts.eventType }))));
  pageFlags(readCommand(pred, 'sports-matches', 'Sports matches (phase 1: FIFA 2026)'))
    .option('--event-type <type>', 'fifa_2026 (default)', parseEventType, 1)
    .option('--status <status>', 'live | upcoming | ended', parseMatchStatus)
    .option('--start <time>', 'matches starting after (epoch ms/s or date)', (v) => parseTime(v, 'start'))
    .option('--end <time>', 'matches starting before', (v) => parseTime(v, 'end'))
    .option('--stage <code>', STAGE_CODES.join(' | '), (v) => {
      const s = STAGE_CODES.find((c) => c.toLowerCase() === v.toLowerCase());
      if (!s) throw new InvalidArgumentError(`stage must be one of: ${STAGE_CODES.join(', ')}`);
      return s;
    })
    .action(
      action(async (opts) =>
        privateClient().alpha.getPredictionSportsMatchList(
          withExtra({ eventType: opts.eventType, status: opts.status, startTime: opts.start, endTime: opts.end, stageCode: opts.stage, limit: opts.limit, pageIndex: opts.page }),
        ),
      ),
    );
  readCommand(pred, 'sports-groups', 'Group-stage standings and matches')
    .option('--event-type <type>', 'fifa_2026 (default)', parseEventType, 1)
    .option('--group <name>', 'group name, e.g. A')
    .action(action(async (opts) => privateClient().alpha.getPredictionSportsGroupStageDetail(withExtra({ eventType: opts.eventType, groupName: opts.group }))));
  readCommand(pred, 'sports-stages', 'Tournament timeline stages')
    .option('--event-type <type>', 'fifa_2026 (default)', parseEventType, 1)
    .action(action(async (opts) => privateClient().alpha.getPredictionSportsTimelineStages({ eventType: opts.eventType })));
}
