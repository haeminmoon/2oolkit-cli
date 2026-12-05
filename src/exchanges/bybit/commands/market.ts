import type { Command } from 'commander';
import { action, readCommand } from '../../../core/cli';
import { isJson } from '../../../core/output';
import { InvalidArgumentError } from 'commander';
import { INTERVAL_TIMES, OPTION_PERIODS } from '../constants';
import type { BybitCategory, BybitDerivCategory, KlineInterval } from '../types';
import { CAT_ALL, CAT_DERIV, CAT_POS, CAT_SLI, categoryOpt, int, oneOfLower, pageOpts, parseKlineInterval, publicClient, timeOpts, view } from './shared';

const KLINE_COLS = ['start', 'open', 'high', 'low', 'close', 'volume', 'turnover'];

/** kline rows → objects for table output (JSON output keeps the native arrays). */
function klineView(opts: any, res: { list: string[][] } & Record<string, unknown>) {
  if (isJson(opts)) return res;
  return res.list.map((row) => Object.fromEntries(row.map((v, i) => [KLINE_COLS[i], i === 0 ? new Date(Number(v)).toISOString() : v])));
}

export type KlinePriceType = 'last' | 'mark' | 'index' | 'premium';

/** Which kline endpoint a `--price-type` maps to (exported for tests). */
export function klineRequest(o: {
  priceType: KlinePriceType;
  category: BybitCategory;
  symbol: string;
  interval: KlineInterval;
  start?: number;
  end?: number;
  limit?: number;
}): { method: 'getKline' | 'getMarkPriceKline' | 'getIndexPriceKline' | 'getPremiumIndexPriceKline'; params: Record<string, unknown> } {
  const base = { symbol: o.symbol, interval: o.interval, start: o.start, end: o.end, limit: o.limit };
  // docs: kline spot|linear|inverse; mark linear|inverse|option; index linear|inverse; premium linear
  const allowed: Record<KlinePriceType, readonly string[]> = { last: CAT_SLI, mark: CAT_POS, index: CAT_DERIV, premium: ['linear'] };
  if (!allowed[o.priceType].includes(o.category)) {
    throw new InvalidArgumentError(`${o.priceType} price kline supports category ${allowed[o.priceType].join(' | ')}`);
  }
  switch (o.priceType) {
    case 'last':
      return { method: 'getKline', params: { category: o.category, ...base } };
    case 'premium':
      return { method: 'getPremiumIndexPriceKline', params: { category: 'linear', ...base } };
    default:
      return { method: o.priceType === 'mark' ? 'getMarkPriceKline' : 'getIndexPriceKline', params: { category: o.category, ...base } };
  }
}

export function registerMarket(cmd: Command): void {
  const market = cmd.command('market').description('Market data (public, no credentials)');

  readCommand(market, 'time', 'Bybit server time').action(action(async () => publicClient().getServerTime()));

  categoryOpt(
    timeOpts(readCommand(market, 'kline <symbol>', 'OHLCV candles, newest first (mark/index/premium via --price-type)')),
    CAT_ALL,
  )
    .option('-i, --interval <interval>', '1,3,5,15,30,60,120,240,360,720,D,W,M or 1m…12h,1d,1w,1M', parseKlineInterval, '60' as KlineInterval)
    .option('--price-type <type>', 'last | mark | index | premium', oneOfLower(['last', 'mark', 'index', 'premium'] as const, 'price-type'), 'last')
    .option('--limit <n>', 'candles (1-1000, default 200; option mark kline 1-500)', int('limit'))
    .action(
      action(async (symbol: string, opts) => {
        const { method, params } = klineRequest({ ...opts, symbol: symbol.toUpperCase() });
        const res = await (publicClient()[method] as (p: any) => Promise<any>)(params);
        return klineView(opts, res);
      }),
    );

  pageOpts(categoryOpt(readCommand(market, 'instruments [symbol]', 'Instrument specs: tick size, qty step, leverage, status'), CAT_ALL), 1000)
    .option('--status <status>', 'PreLaunch | Trading | Delivering | Closed')
    .option('--base-coin <coin>', 'filter by base coin (linear/inverse/option; option default BTC, `All` = every option)')
    .option('--symbol-type <type>', 'symbol type filter (e.g. innovation, xstocks)')
    .option('--all', 'follow pagination and return every instrument')
    .action(
      action(async (symbol: string | undefined, opts) => {
        const c = publicClient();
        if (opts.all && !symbol) return c.getAllInstruments(opts.category, { status: opts.status, baseCoin: opts.baseCoin, symbolType: opts.symbolType });
        return view(
          opts,
          await c.getInstrumentsInfo({
            category: opts.category,
            symbol: symbol?.toUpperCase(),
            status: opts.status,
            baseCoin: opts.baseCoin,
            symbolType: opts.symbolType,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        );
      }),
    );

  categoryOpt(readCommand(market, 'orderbook <symbol>', 'Order book snapshot'), CAT_ALL)
    .option('--limit <n>', 'levels per side (1-1000; default spot 1, derivatives 25; option 1-25, default 1)', int('limit'))
    .action(action(async (symbol: string, opts) => publicClient().getOrderbook({ category: opts.category, symbol: symbol.toUpperCase(), limit: opts.limit })));

  categoryOpt(readCommand(market, 'full-orderbook <symbol>', 'Full-depth order book snapshot (seed for `stream orderbook-full`)'), CAT_SLI).action(
    action(async (symbol: string, opts) => publicClient().getFullOrderbook({ category: opts.category, symbol: symbol.toUpperCase() })),
  );

  categoryOpt(readCommand(market, 'rpi-orderbook <symbol>', 'Order book including RPI quotes'), CAT_SLI)
    .option('--limit <n>', 'levels per side (1-50)', int('limit'), 50)
    .action(action(async (symbol: string, opts) => publicClient().getRpiOrderbook({ category: opts.category, symbol: symbol.toUpperCase(), limit: opts.limit })));

  categoryOpt(readCommand(market, 'ticker <symbol>', '24h ticker for one symbol'), CAT_ALL).action(
    action(async (symbol: string, opts) => view(opts, await publicClient().getTickers({ category: opts.category, symbol: symbol.toUpperCase() }))),
  );

  categoryOpt(readCommand(market, 'tickers', '24h tickers for every symbol of a category (option: --base-coin required)'), CAT_ALL)
    .option('--base-coin <coin>', 'option only: base coin, e.g. BTC')
    .option('--exp-date <date>', 'option only: expiry, e.g. 25DEC22')
    .action(
      action(async (opts) => {
        if (opts.category === 'option' && !opts.baseCoin) throw new InvalidArgumentError('option tickers need --base-coin (or use `ticker <symbol>`)');
        if (opts.category !== 'option' && (opts.baseCoin || opts.expDate)) throw new InvalidArgumentError('--base-coin / --exp-date apply to option only');
        return view(opts, await publicClient().getTickers({ category: opts.category, baseCoin: opts.baseCoin?.toUpperCase(), expDate: opts.expDate?.toUpperCase() }));
      }),
    );

  categoryOpt(timeOpts(readCommand(market, 'funding-history <symbol>', 'Funding rate history (--start requires --end)')), CAT_DERIV)
    .option('--limit <n>', 'rows (1-200)', int('limit'))
    .action(
      action(async (symbol: string, opts) =>
        view(
          opts,
          await publicClient().getFundingRateHistory({
            category: opts.category as BybitDerivCategory,
            symbol: symbol.toUpperCase(),
            startTime: opts.start,
            endTime: opts.end,
            limit: opts.limit,
          }),
        ),
      ),
    );

  categoryOpt(readCommand(market, 'trades [symbol]', 'Recent public trades (symbol optional for option)'), CAT_ALL)
    .option('--base-coin <coin>', 'option only: base coin (default BTC)')
    .option('--option-type <type>', 'option only: call | put', (v) => ({ call: 'Call', put: 'Put' })[v.toLowerCase()] ?? oneOfLower(['call', 'put'] as const, 'option-type')(v))
    .option('--limit <n>', 'rows (spot 1-60, others 1-1000)', int('limit'))
    .action(
      action(async (symbol: string | undefined, opts) => {
        if (opts.category !== 'option' && !symbol) throw new InvalidArgumentError('symbol is required for spot / linear / inverse');
        if (opts.category !== 'option' && (opts.baseCoin || opts.optionType)) throw new InvalidArgumentError('--base-coin / --option-type apply to option only');
        return view(
          opts,
          await publicClient().getRecentTrades({
            category: opts.category,
            symbol: symbol?.toUpperCase(),
            baseCoin: opts.baseCoin?.toUpperCase(),
            optionType: opts.optionType,
            limit: opts.limit,
          }),
        );
      }),
    );

  pageOpts(categoryOpt(timeOpts(readCommand(market, 'open-interest <symbol>', 'Open interest history')), CAT_DERIV), 200)
    .option('--interval <interval>', INTERVAL_TIMES.join(' | '), oneOfLower(INTERVAL_TIMES, 'interval'), '1h')
    .action(
      action(async (symbol: string, opts) =>
        view(
          opts,
          await publicClient().getOpenInterest({
            category: opts.category,
            symbol: symbol.toUpperCase(),
            intervalTime: opts.interval,
            startTime: opts.start,
            endTime: opts.end,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        ),
      ),
    );

  readCommand(market, 'insurance [coin]', 'Insurance pool balances').action(
    action(async (coin: string | undefined, opts) => view(opts, await publicClient().getInsurance({ coin: coin?.toUpperCase() }))),
  );

  categoryOpt(readCommand(market, 'risk-limit [symbol]', 'Risk limit tiers (max leverage / position value)'), CAT_DERIV)
    .option('--cursor <cursor>', 'nextPageCursor')
    .action(
      action(async (symbol: string | undefined, opts) =>
        view(opts, await publicClient().getRiskLimit({ category: opts.category, symbol: symbol?.toUpperCase(), cursor: opts.cursor })),
      ),
    );

  pageOpts(categoryOpt(readCommand(market, 'delivery-price [symbol]', 'Delivery price of expiring futures / options'), CAT_POS), 200)
    .option('--base-coin <coin>', 'option only: base coin (default BTC)')
    .option('--settle-coin <coin>', 'settle coin (default USDC)')
    .action(
      action(async (symbol: string | undefined, opts) =>
        view(
          opts,
          await publicClient().getDeliveryPrice({
            category: opts.category,
            symbol: symbol?.toUpperCase(),
            baseCoin: opts.baseCoin?.toUpperCase(),
            settleCoin: opts.settleCoin?.toUpperCase(),
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        ),
      ),
    );

  pageOpts(categoryOpt(timeOpts(readCommand(market, 'long-short-ratio <symbol>', 'Long/short account ratio')), CAT_DERIV), 500)
    .option('--period <period>', INTERVAL_TIMES.join(' | '), oneOfLower(INTERVAL_TIMES, 'period'), '1h')
    .action(
      action(async (symbol: string, opts) =>
        view(
          opts,
          await publicClient().getLongShortRatio({
            category: opts.category,
            symbol: symbol.toUpperCase(),
            period: opts.period,
            startTime: opts.start,
            endTime: opts.end,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        ),
      ),
    );

  categoryOpt(readCommand(market, 'price-limit <symbol>', 'Current max buy / min sell limit price'), CAT_SLI).action(
    action(async (symbol: string, opts) => publicClient().getOrderPriceLimit({ category: opts.category, symbol: symbol.toUpperCase() })),
  );

  readCommand(market, 'adl-alert [symbol]', 'ADL alert and insurance pool state').action(
    action(async (symbol: string | undefined, opts) => view(opts, await publicClient().getAdlAlert({ symbol: symbol?.toUpperCase() }))),
  );

  readCommand(market, 'index-components <indexName>', 'Index price components (e.g. BTCUSDT)').action(
    action(async (indexName: string) => publicClient().getIndexPriceComponents({ indexName: indexName.toUpperCase() })),
  );

  readCommand(market, 'fee-groups', 'Contract fee group structure')
    .option('--group-id <id>', 'group id (1, 5, 6, 7, 9)')
    .action(action(async (opts) => publicClient().getFeeGroupInfo({ groupId: opts.groupId })));

  pageOpts(categoryOpt(readCommand(market, 'instrument-summary [symbol]', 'Instrument summary and trading increments (linear / option)'), ['linear', 'option']), 1000)
    .option('--symbol-type <type>', 'instrument type')
    .option('--market-region <region>', 'HK | US | CN | KR …')
    .option('--base-coin <coin>', 'base coin, e.g. NVDA')
    .action(
      action(async (symbol: string | undefined, opts) =>
        view(
          opts,
          await publicClient().getInstrumentSummary({
            category: opts.category,
            symbol: symbol?.toUpperCase(),
            symbolType: opts.symbolType,
            marketRegion: opts.marketRegion,
            baseCoin: opts.baseCoin,
            limit: opts.limit,
            cursor: opts.cursor,
          }),
        ),
      ),
    );

  readCommand(market, 'announcements', 'Bybit announcements')
    .option('--locale <locale>', 'language, e.g. en-US', 'en-US')
    .option('--type <type>', 'announcement type (e.g. new_crypto, delistings, maintenance_updates)')
    .option('--tag <tag>', 'announcement tag')
    .option('--page <n>', 'page number', int('page'))
    .option('--limit <n>', 'rows per page', int('limit'))
    .action(
      action(async (opts) =>
        view(opts, await publicClient().getAnnouncements({ locale: opts.locale, type: opts.type, tag: opts.tag, page: opts.page, limit: opts.limit })),
      ),
    );

  readCommand(market, 'system-status', 'Platform maintenance / incident status')
    .option('--id <id>', 'status id')
    .option('--state <state>', 'scheduled | ongoing | completed | canceled')
    .action(action(async (opts) => view(opts, await publicClient().getSystemStatus({ id: opts.id, state: opts.state }))));

  timeOpts(readCommand(market, 'volatility', 'Option historical volatility (default 7-day average)'))
    .option('--base-coin <coin>', 'base coin (default BTC)')
    .option('--quote-coin <coin>', 'USD (default) | USDT', (v) => oneOfLower(['USD', 'USDT'] as const, 'quote-coin')(v.toUpperCase()))
    .option('--period <days>', OPTION_PERIODS.join(' | '), (v) => {
      const n = int('period')(v);
      if (!(OPTION_PERIODS as readonly number[]).includes(n)) throw new InvalidArgumentError(`period must be one of: ${OPTION_PERIODS.join(', ')}`);
      return n;
    })
    .action(
      action(async (opts) =>
        publicClient().getHistoricalVolatility({ baseCoin: opts.baseCoin?.toUpperCase(), quoteCoin: opts.quoteCoin, period: opts.period, startTime: opts.start, endTime: opts.end }),
      ),
    );

  readCommand(market, 'new-delivery-price <baseCoin>', 'Latest 50 option delivery prices of a base coin')
    .option('--settle-coin <coin>', 'settle coin (default USDT)')
    .action(
      action(async (baseCoin: string, opts) =>
        view(opts, await publicClient().getNewDeliveryPrice({ baseCoin: baseCoin.toUpperCase(), settleCoin: opts.settleCoin?.toUpperCase() })),
      ),
    );

  readCommand(market, 'option-base-coins', 'Option base coins (display names, launch times, tradable)')
    .option('--underlying-type <types>', '0 crypto, 1 commodity, 2 stock, 3 forex, 4 oil (comma separated)', (v) => {
      if (!/^[0-4](,[0-4])*$/.test(v)) throw new InvalidArgumentError('underlying-type must be one of: 0, 1, 2, 3, 4 (comma separated)');
      return v;
    })
    .action(action(async (opts) => view(opts, await publicClient().getOptionBaseCoins({ underlyingType: opts.underlyingType }))));

  pageOpts(readCommand(market, 'corporate-actions', 'TradFi option corporate actions: splits and dividends (14 days)'))
    .option('--base-coin <coin>', 'underlying, e.g. AAPL')
    .option('--action-type <type>', 'ForwardSplit | ReverseSplit | Dividend', oneOfLower(['ForwardSplit', 'ReverseSplit', 'Dividend'] as const, 'action-type'))
    .action(
      action(async (opts) =>
        view(
          opts,
          await publicClient().getCorporateActions({ category: 'option', baseCoin: opts.baseCoin?.toUpperCase(), actionType: opts.actionType, limit: opts.limit, cursor: opts.cursor }),
        ),
      ),
    );

  readCommand(market, 'margin-vip-data', 'Spot margin VIP borrow data (public)')
    .option('--vip-level <level>', 'VIP level, e.g. "No VIP"')
    .option('--currency <coin>', 'coin')
    .action(action(async (opts) => publicClient().getSpotMarginVipData({ vipLevel: opts.vipLevel, currency: opts.currency?.toUpperCase() })));

  readCommand(market, 'margin-collateral', 'Spot margin tiered collateral ratio (public)')
    .option('--currency <coin>', 'coin')
    .action(action(async (opts) => publicClient().getSpotMarginTieredCollateralRatio({ currency: opts.currency?.toUpperCase() })));
}
