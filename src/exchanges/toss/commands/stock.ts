import type { Command } from 'commander';
import { readCommand } from '../../../core/cli';
import { LISTING_STATUSES, MAX_TREND_RECORDS, SECURITY_TYPES, STOCK_MARKETS } from '../constants';
import type { TossClient } from '../client';
import type { TossTrendParams } from '../types';
import { enumArg, intArg, parseBool, parseDate, parseSymbol, parseSymbols, run, tossClient, view } from './shared';

type TrendMethod = keyof Pick<
  TossClient,
  'getStockInvestorTrading' | 'getStockProgramTrades' | 'getStockShortSelling' | 'getStockCreditTrades' | 'getStockSecuritiesLending'
>;

const TRENDS: Array<{ name: string; method: TrendMethod; description: string }> = [
  { name: 'investor-trading', method: 'getStockInvestorTrading', description: 'KR daily volume by investor (individual / foreigner / institution + breakdown)' },
  { name: 'program-trades', method: 'getStockProgramTrades', description: 'KR daily program trading (arbitrage / non-arbitrage, KRX only)' },
  { name: 'short-selling', method: 'getStockShortSelling', description: 'KR daily short-selling volume, amount and ratios' },
  { name: 'credit-trades', method: 'getStockCreditTrades', description: 'KR daily margin loan / stock loan balances (T+1)' },
  { name: 'securities-lending', method: 'getStockSecuritiesLending', description: 'KR daily institutional securities lending' },
];

export function registerStock(cmd: Command): void {
  const stock = cmd.command('stock').description('Stock master data, warnings and KR supply/demand trends');

  readCommand(stock, 'info <symbols>', 'Master data for up to 200 symbols (name, market, currency, listing, suspension)')
    .action(run(async (symbols: string) => tossClient().getStocks(parseSymbols(symbols))));

  readCommand(stock, 'list', 'Every tradable symbol of one market (cache daily; NASDAQ ≈ 2,800 rows)')
    .requiredOption('-m, --market <market>', STOCK_MARKETS.join(' | '), enumArg(STOCK_MARKETS, 'market'))
    .option('--status <status>', `${LISTING_STATUSES.join(' | ')} (default ACTIVE)`, enumArg(LISTING_STATUSES, 'status'))
    .option('--security-type <type>', SECURITY_TYPES.join(' | '), enumArg(SECURITY_TYPES, 'security-type'))
    .option('--common-share <bool>', 'true = common shares only, false = preferred only', parseBool)
    .action(
      run(async (opts) =>
        tossClient().listStocks({ market: opts.market, status: opts.status, securityType: opts.securityType, commonShare: opts.commonShare }),
      ),
    );

  readCommand(stock, 'warnings <symbol>', 'Active buy warnings and VI (liquidation, overheated, caution/warning/risk, VI)')
    .action(run(async (symbol: string) => tossClient().getStockWarnings(parseSymbol(symbol))));

  for (const t of TRENDS) {
    readCommand(stock, `${t.name} <symbol>`, t.description)
      .option('--count <n>', `records (1-${MAX_TREND_RECORDS}, default 10)`, intArg('count', 1, MAX_TREND_RECORDS))
      .option('--until <date>', 'inclusive YYYY-MM-DD (pass the previous nextUntil to page back)')
      .action(
        run(async (symbol: string, opts) => {
          const params: TossTrendParams = {
            symbol: parseSymbol(symbol),
            count: opts.count,
            until: opts.until ? parseDate(opts.until, 'until') : undefined,
          };
          const res = (await tossClient()[t.method](params)) as { records: unknown[]; nextUntil?: string | null };
          return view(opts, res, (r) => r.records, (r) => r.nextUntil);
        }),
      );
  }
}
