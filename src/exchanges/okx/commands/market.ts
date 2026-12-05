import type { Command } from 'commander';
import { action, readCommand } from '../../../core/cli';
import { isJson } from '../../../core/output';
import type { OkxCandle, OkxOrderBook } from '../types';
import { endpoint, int, P, publicClient } from './shared';

/** Candle rows → objects for table output (JSON output keeps OKX's arrays). */
export function candleRows(rows: OkxCandle[]): Record<string, string>[] {
  return rows.map((r) => ({
    ts: r[0],
    time: new Date(Number(r[0])).toISOString(),
    open: r[1],
    high: r[2],
    low: r[3],
    close: r[4],
    vol: r[5] ?? '',
    volCcy: r[6] ?? '',
    volCcyQuote: r[7] ?? '',
    confirm: r[8] ?? '',
  }));
}

/** Order book → one row per level for table output: asks (best last) then bids (best first). */
export function bookRows(book: OkxOrderBook | undefined): Record<string, string>[] {
  if (!book) return [];
  const level = (side: string) => (l: string[]) => ({ side, px: l[0], sz: l[1], orders: l[3] ?? l[2] ?? '' });
  return [...[...book.asks].reverse().map(level('ask')), ...book.bids.map(level('bid'))];
}

const BAR_DESC = 'bar: 1m 3m 5m 15m 30m 1H 2H 4H, 6H 12H 1D 2D 3D 1W 1M 3M (UTC+8), 6Hutc 12Hutc 1Dutc 2Dutc 3Dutc 1Wutc 1Mutc 3Mutc';

export function registerMarketCommands(cmd: Command): void {
  const market = cmd.command('market').description('Market & public data — instruments, tickers, books, candles, funding, OI (no credentials)');

  endpoint(market, {
    cmd: 'instruments',
    desc: 'Instrument specs: tickSz, lotSz, minSz, ctVal, lever, state (GET /public/instruments)',
    params: [P.instType(true), P.instFamily(), P.instId(false), { name: 'seriesId', desc: 'event contract series id (required for EVENTS), e.g. BTC-ABOVE-DAILY' }],
    run: (c, p) => c.getInstruments(p as never),
  });

  endpoint(market, {
    cmd: 'ticker <instId>',
    desc: 'Latest price, best bid/ask and 24h volume for one instrument',
    run: (c, p) => c.getTicker(p as never),
  });

  endpoint(market, {
    cmd: 'tickers',
    desc: 'Tickers for every instrument of a type',
    params: [P.instType(true, ['SPOT', 'SWAP', 'FUTURES', 'OPTION', 'EVENTS']), P.instFamily()],
    run: (c, p) => c.getTickers(p as never),
  });

  readCommand(market, 'orderbook <instId>', 'Order book (books; --full up to 5000 levels; --rpi includes RPI liquidity)')
    .option('-d, --depth <n>', 'levels per side (books/rpi max 400, full max 5000; default 1)', int('depth'))
    .option('--full', 'GET /market/books-full')
    .option('--rpi', 'GET /market/books-rpi ([px, totalQty, nonRpiQty, count])')
    .action(
      action(async (instId: string, opts) => {
        const c = publicClient();
        const p = { instId, sz: opts.depth };
        const data = opts.full ? await c.getFullOrderBook(p) : opts.rpi ? await c.getRpiOrderBook(p) : await c.getOrderBook(p);
        return isJson(opts) ? data : bookRows(data?.[0]);
      }),
    );

  readCommand(market, 'candles <instId>', 'OHLCV candles, newest first ([ts,o,h,l,c,vol,volCcy,volCcyQuote,confirm])')
    .option('-i, --bar <bar>', BAR_DESC, '1m')
    .option('--after <ts>', 'records earlier than this ts')
    .option('--before <ts>', 'records newer than this ts')
    .option('--limit <n>', 'rows per request (max 300)', int('limit'))
    .option('--history', 'use history-candles (older data; 1s bars available)')
    .option('--count <n>', 'fetch the latest n bars, paging automatically (candles → history-candles)', int('count'))
    .option('--adjust <type>', 'equity perpetuals: forward')
    .action(
      action(async (instId: string, opts) => {
        const c = publicClient();
        let rows: OkxCandle[];
        if (opts.count) rows = await c.getRecentCandles(instId, opts.bar, opts.count);
        else {
          const p = { instId, bar: opts.bar, after: opts.after, before: opts.before, limit: opts.limit, adjust: opts.adjust };
          rows = opts.history ? await c.getHistoryCandles(p) : await c.getCandles(p);
        }
        return isJson(opts) ? rows : candleRows(rows);
      }),
    );

  for (const [name, desc, recent, history] of [
    ['index-candles <instId>', 'Index candles (instId = index, e.g. BTC-USD)', 'getIndexCandles', 'getHistoryIndexCandles'],
    ['mark-candles <instId>', 'Mark-price candles', 'getMarkPriceCandles', 'getHistoryMarkPriceCandles'],
  ] as const) {
    readCommand(market, name, desc)
      .option('-i, --bar <bar>', BAR_DESC, '1m')
      .option('--after <ts>', 'records earlier than this ts')
      .option('--before <ts>', 'records newer than this ts')
      .option('--limit <n>', 'rows per request (max 100)', int('limit'))
      .option('--history', 'use the history endpoint')
      .action(
        action(async (instId: string, opts) => {
          const c = publicClient();
          const p = { instId, bar: opts.bar, after: opts.after, before: opts.before, limit: opts.limit };
          const rows = await (opts.history ? c[history](p) : c[recent](p));
          return isJson(opts) ? rows : candleRows(rows);
        }),
      );
  }

  readCommand(market, 'trades <instId>', 'Recent public trades (--history: last 3 months, paginated)')
    .option('--limit <n>', 'rows (recent max 500, history max 100)', int('limit'))
    .option('--history', 'GET /market/history-trades')
    .option('--type <type>', 'history pagination: 1 by tradeId (default), 2 by ts')
    .option('--after <id>', 'history: records earlier than this tradeId/ts')
    .option('--before <id>', 'history: records newer than this tradeId')
    .action(
      action(async (instId: string, opts) => {
        const c = publicClient();
        if (opts.history) return c.getHistoryTrades({ instId, type: opts.type, after: opts.after, before: opts.before, limit: opts.limit });
        return c.getTrades({ instId, limit: opts.limit });
      }),
    );

  endpoint(market, {
    cmd: 'funding-rate <instId>',
    desc: 'Current and next funding rate (instId or ANY for every perpetual)',
    run: (c, p) => c.getFundingRate(p as never),
  });

  endpoint(market, {
    cmd: 'funding-history <instId>',
    desc: 'Settled funding rates (max 400 per request)',
    params: [P.before('records newer than this fundingTime'), P.after('records earlier than this fundingTime'), P.limit(400)],
    run: (c, p) => c.getFundingRateHistory(p as never),
  });

  endpoint(market, {
    cmd: 'open-interest',
    desc: 'Open interest (contracts, coin, USD)',
    params: [P.instType(true, ['SWAP', 'FUTURES', 'OPTION', 'EVENTS']), P.instFamily(), P.instId()],
    run: (c, p) => c.getOpenInterest(p as never),
  });

  endpoint(market, {
    cmd: 'mark-price',
    desc: 'Mark price',
    params: [P.instType(true, ['MARGIN', 'SWAP', 'FUTURES', 'OPTION', 'EVENTS']), P.instFamily(), P.instId()],
    run: (c, p) => c.getMarkPrice(p as never),
  });

  endpoint(market, {
    cmd: 'price-limit <instId>',
    desc: 'Highest buy / lowest sell price allowed right now',
    run: (c, p) => c.getPriceLimit(p as never),
  });

  endpoint(market, {
    cmd: 'position-tiers',
    desc: 'Position tiers: max size per leverage (maxSz in contracts)',
    params: [
      P.instType(true, ['MARGIN', 'SWAP', 'FUTURES', 'OPTION']),
      { name: 'tdMode', desc: 'trade mode', required: true, choices: ['cross', 'isolated'] },
      { name: 'instFamily', desc: 'instrument family (required for SWAP/FUTURES/OPTION; up to 5, comma separated)' },
      P.instId(false, 'MARGIN instrument id(s), up to 5'),
      P.ccy(false, 'margin currency (cross MARGIN)'),
      { name: 'tier', desc: 'tier' },
    ],
    run: (c, p) => c.getPositionTiers(p as never),
  });

  endpoint(market, {
    cmd: 'index-tickers',
    desc: 'Index prices (pass --quote-ccy or --index)',
    params: [
      { name: 'quoteCcy', desc: 'USD | USDT | BTC | USDC' },
      { name: 'instId', flag: '--index', desc: 'index, e.g. BTC-USD' },
    ],
    run: (c, p) => c.getIndexTickers(p as never),
  });

  endpoint(market, {
    cmd: 'index-components <index>',
    desc: 'Constituent exchanges and weights of an index',
    run: (c, p) => c.getIndexComponents(p as never),
  });

  endpoint(market, {
    cmd: 'estimated-price <instId>',
    desc: 'Estimated delivery/exercise price (FUTURES/OPTION, 1h before delivery)',
    run: (c, p) => c.getEstimatedPrice(p as never),
  });

  endpoint(market, {
    cmd: 'estimated-settlement <instId>',
    desc: 'Estimated futures settlement price',
    run: (c, p) => c.getEstimatedSettlementInfo(p as never),
  });

  endpoint(market, {
    cmd: 'settlement-history <instFamily>',
    desc: 'Futures settlement history',
    params: [P.after(), P.before(), P.limit()],
    run: (c, p) => c.getSettlementHistory(p as never),
  });

  endpoint(market, {
    cmd: 'delivery-history',
    desc: 'Futures delivery / option exercise history (3 months)',
    params: [P.instType(true, ['FUTURES', 'OPTION']), P.instFamily(true), P.after(), P.before(), P.limit()],
    run: (c, p) => c.getDeliveryExerciseHistory(p as never),
  });

  endpoint(market, {
    cmd: 'premium-history <instId>',
    desc: 'Perpetual premium index history (6 months)',
    params: [P.after(), P.before(), P.limit()],
    run: (c, p) => c.getPremiumHistory(p as never),
  });

  endpoint(market, {
    cmd: 'insurance-fund',
    desc: 'Insurance fund balance history',
    params: [
      P.instType(true, ['MARGIN', 'SWAP', 'FUTURES', 'OPTION']),
      { name: 'type', desc: 'liquidation_balance_deposit | bankruptcy_loss | rebalance' },
      P.instFamily(),
      P.ccy(false, 'currency (MARGIN)'),
      P.before(),
      P.after(),
      P.limit(),
    ],
    run: (c, p) => c.getInsuranceFund(p as never),
  });

  endpoint(market, {
    cmd: 'contract-convert',
    desc: 'Convert coin ↔ contracts server-side (type 1 coin→contracts, 2 contracts→coin)',
    params: [
      P.instId(true),
      { name: 'sz', desc: 'quantity (coin for type 1, contracts for type 2)', kind: 'dec', required: true },
      { name: 'type', desc: 'conversion direction', choices: ['1', '2'] },
      { name: 'px', desc: 'price (required for inverse / USD unit conversions)', kind: 'dec' },
      { name: 'unit', desc: 'coin unit', choices: ['coin', 'usds'] },
      { name: 'opType', desc: 'rounding: open (down) | close (nearest, default)', choices: ['open', 'close'] },
    ],
    run: (c, p) => c.convertContractCoin(p as never),
  });

  endpoint(market, {
    cmd: 'underlying',
    desc: 'Underlyings',
    params: [P.instType(true, ['SWAP', 'FUTURES', 'OPTION'])],
    run: (c, p) => c.getUnderlying(p as never),
  });

  endpoint(market, {
    cmd: 'interest-rate-loan-quota',
    desc: 'Margin interest rates and loan quotas',
    run: (c) => c.getInterestRateLoanQuota(),
  });

  endpoint(market, {
    cmd: 'discount-rate',
    desc: 'Collateral discount rate tiers and interest-free quota',
    params: [P.ccy()],
    run: (c, p) => c.getDiscountRateInterestFreeQuota(p as never),
  });

  endpoint(market, { cmd: 'exchange-rate', desc: 'USD/CNY average rate (2 weeks)', run: (c) => c.getExchangeRate() });
  endpoint(market, { cmd: 'volume-24h', desc: 'Platform 24h total volume', run: (c) => c.getPlatform24Volume() });

  endpoint(market, {
    cmd: 'call-auction <instId>',
    desc: 'Call auction details (pre-open)',
    run: (c, p) => c.getCallAuctionDetails(p as never),
  });

  endpoint(market, {
    cmd: 'option-summary <instFamily>',
    desc: 'Option market data: greeks, IV, forward price',
    params: [{ name: 'expTime', desc: 'expiry YYMMDD' }],
    run: (c, p) => c.getOptionSummary(p as never),
  });

  endpoint(market, {
    cmd: 'option-trades',
    desc: 'Public option trades (pass --symbol or --inst-family)',
    params: [P.instId(false, 'option instrument id'), P.instFamily(), { name: 'optType', desc: 'C | P', choices: ['C', 'P'] }],
    run: (c, p) => c.getOptionTrades(p as never),
  });

  endpoint(market, {
    cmd: 'option-family-trades <instFamily>',
    desc: 'Latest option trades of an instrument family, grouped',
    run: (c, p) => c.getOptionFamilyTrades(p as never),
  });

  endpoint(market, {
    cmd: 'tick-bands',
    desc: 'Option tick size bands',
    params: [P.instType(true, ['OPTION', 'EVENTS']), P.instFamily()],
    run: (c, p) => c.getInstrumentTickBands(p as never),
  });

  endpoint(market, {
    cmd: 'delta-hedge-currencies',
    desc: 'Delta hedge currency mapping',
    params: [P.ccy(false, 'currency')],
    run: (c, p) => c.getDeltaHedgeCurrencies(p as never),
  });

  endpoint(market, {
    cmd: 'corporate-actions',
    desc: 'Corporate actions for equity perpetuals',
    params: [{ name: 'ticker', desc: 'stock ticker, e.g. AAPL' }, P.instId(false, 'instrument, e.g. AAPL-USDT-SWAP'), P.limit(), P.after(), P.before()],
    run: (c, p) => c.getCorporateActions(p as never),
  });

  // event contracts (instType EVENTS): series → events → markets (instIds)
  endpoint(market, {
    cmd: 'event-series',
    desc: 'Event contract series (all when --series-id is omitted)',
    params: [{ name: 'seriesId', desc: 'series id, e.g. BTC-ABOVE-DAILY' }],
    run: (c, p) => c.getEventContractSeries(p as never),
  });

  const eventState = { name: 'state', desc: 'preopen | live | settling | expired', choices: ['preopen', 'live', 'settling', 'expired'] } as const;
  endpoint(market, {
    cmd: 'event-events <seriesId>',
    desc: 'Events of an event contract series',
    params: [{ name: 'eventId', desc: 'event id, e.g. BTC-ABOVE-DAILY-260224-1600' }, eventState, P.limit(), P.before('records newer than this expTime'), P.after('records earlier than this expTime')],
    run: (c, p) => c.getEventContractEvents(p as never),
  });

  endpoint(market, {
    cmd: 'event-markets <seriesId>',
    desc: 'Tradable markets (instIds) of an event contract series',
    params: [{ name: 'eventId', desc: 'event id' }, P.instId(false, 'market instId, e.g. BTC-ABOVE-DAILY-260224-1600-65000'), eventState, P.limit(), P.before('records newer than this expTime'), P.after('records earlier than this expTime')],
    run: (c, p) => c.getEventContractMarkets(p as never),
  });

  endpoint(market, {
    cmd: 'history-data',
    desc: 'Download links for historical market data files (trades, candles, funding, order books)',
    params: [
      { name: 'module', desc: '1 trades, 2 1m candles, 3 funding, 4 400-level book, 5 5000-level book, 6 50-level book, …', required: true },
      P.instType(true, ['SPOT', 'FUTURES', 'SWAP', 'OPTION']),
      { name: 'instIdList', desc: 'instrument ids, comma separated, or ANY' },
      { name: 'instFamilyList', desc: 'instrument families, comma separated, or ANY' },
      { name: 'dateAggrType', desc: 'aggregation', required: true, choices: ['daily', 'monthly'] },
      { name: 'begin', desc: 'begin (inclusive)', kind: 'time', required: true },
      { name: 'end', desc: 'end (inclusive)', kind: 'time', required: true },
    ],
    run: (c, p) => c.getMarketDataHistory(p as never),
  });

  endpoint(market, {
    cmd: 'economic-calendar',
    desc: 'Macro economic calendar (OKX requires an API key for this endpoint)',
    auth: true,
    params: [
      { name: 'region', desc: 'country/region, e.g. united_states' },
      { name: 'importance', desc: '1 low, 2 medium, 3 high', choices: ['1', '2', '3'] },
      P.before(),
      P.after(),
      P.limit(),
    ],
    run: (c, p) => c.getEconomicCalendar(p as never),
  });
}
