import type { Command } from 'commander';
import { parseList, readCommand } from '../../../core/cli';
import { CURRENCIES, MAX_PAGE_LIMIT, TRANSACTION_TYPES, type TossTransactionTypeCode } from '../constants';
import type { TossHoldingsOverview } from '../types';
import { addAccountOption, collectPages, enumArg, intArg, parseDate, parseSymbol, run, tossClient, view } from './shared';

export function parseTransactionTypes(v: string): TossTransactionTypeCode[] {
  const one = enumArg(TRANSACTION_TYPES, 'transaction type');
  return parseList(v).map(one);
}

/** Holdings as rows + a per-currency total line (table mode). */
export function holdingsRows(h: TossHoldingsOverview) {
  const rows: Array<Record<string, unknown>> = h.items.map((i) => ({
    symbol: i.symbol,
    name: i.name,
    qty: i.quantity,
    avgPrice: i.averagePurchasePrice,
    lastPrice: i.lastPrice,
    value: i.marketValue.amount,
    pnl: i.profitLoss.amount,
    pnlRate: i.profitLoss.rate,
    dailyPnl: i.dailyProfitLoss.amount,
    currency: i.currency,
  }));
  for (const ccy of ['krw', 'usd'] as const) {
    const value = h.marketValue.amount[ccy];
    if (value === null || value === undefined) continue;
    rows.push({
      symbol: `TOTAL ${ccy.toUpperCase()}`,
      name: '',
      qty: '',
      avgPrice: '',
      lastPrice: '',
      value,
      pnl: h.profitLoss.amount[ccy] ?? '',
      pnlRate: h.profitLoss.rate,
      dailyPnl: h.dailyProfitLoss.amount[ccy] ?? '',
      currency: ccy.toUpperCase(),
    });
  }
  return rows;
}

export function registerAccount(cmd: Command): void {
  const account = cmd.command('account').description('Accounts, holdings, transactions, buying power, commissions');

  readCommand(account, 'list', 'Usable accounts (accountSeq feeds -a / `config set toss accountSeq`)')
    .action(run(async () => tossClient().getAccounts()));

  addAccountOption(readCommand(account, 'holdings', 'KR/US stock holdings with valuation and P/L').alias('balances'))
    .option('-s, --symbol <symbol>', 'only this symbol (totals recomputed for it)', parseSymbol)
    .action(
      run(async (opts) => {
        const h = await tossClient().getHoldings({ symbol: opts.symbol, accountSeq: opts.account });
        return view(opts, h, holdingsRows);
      }),
    );

  addAccountOption(readCommand(account, 'transactions', 'Trades, cash, FX, dividends, interest, fees, transfers (unsettled first)'))
    .option('--types <types>', `comma list: ${TRANSACTION_TYPES.join(',')}`, parseTransactionTypes)
    .option('--start <date>', 'settlement date from (inclusive, KST)', (v) => parseDate(v, 'start'))
    .option('--end <date>', 'settlement date to (inclusive, KST; omit to include unsettled)', (v) => parseDate(v, 'end'))
    .option('--cursor <cursor>', 'nextCursor from the previous page')
    .option('--limit <n>', `rows per page (1-${MAX_PAGE_LIMIT}, default 20)`, intArg('limit', 1, MAX_PAGE_LIMIT))
    .option('--all', 'follow nextCursor through every page')
    .option('--max-pages <n>', 'page cap with --all (default 50)', intArg('max-pages', 1, 10_000), 50)
    .action(
      run(async (opts) => {
        const client = tossClient();
        const fetchPage = (cursor: string | undefined) =>
          client.getTransactions({
            transactionTypes: opts.types,
            from: opts.start,
            to: opts.end,
            cursor,
            limit: opts.limit,
            accountSeq: opts.account,
          });
        if (opts.all) {
          const all = await collectPages(fetchPage, (p) => p.transactions, opts.maxPages, opts.cursor);
          return view(opts, { transactions: all.rows, nextCursor: all.nextCursor, hasNext: all.hasNext }, (r) => r.transactions, (r) => r.nextCursor);
        }
        return view(opts, await fetchPage(opts.cursor), (r) => r.transactions, (r) => r.nextCursor);
      }),
    );

  addAccountOption(readCommand(account, 'buying-power [currency]', 'Cash buying power without margin (KRW or USD; no auto FX for US orders)'))
    .action(
      run(async (currency: string | undefined, opts) =>
        tossClient().getBuyingPower({ currency: enumArg(CURRENCIES, 'currency')(currency ?? 'KRW'), accountSeq: opts.account }),
      ),
    );

  addAccountOption(readCommand(account, 'sellable <symbol>', 'Sellable quantity for a symbol'))
    .action(run(async (symbol: string, opts) => tossClient().getSellableQuantity({ symbol: parseSymbol(symbol), accountSeq: opts.account })));

  addAccountOption(readCommand(account, 'commissions', 'Commission rate per market (decimal ratio: 0.00015 = 0.015%)'))
    .action(run(async (opts) => tossClient().getCommissions({ accountSeq: opts.account })));
}
