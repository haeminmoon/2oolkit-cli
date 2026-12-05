import { Command } from 'commander';
import { parseDecimal, readCommand } from '../../../core/cli';
import { act, parseSide, publicClient } from './shared';

export function registerStockCommands(cmd: Command): void {
  const stock = cmd.command('stock').description('Tokenized stocks: sessions, holidays, securities, indicative quotes (public)');

  readCommand(stock, 'sessions', 'Market sessions (hours, timezone, weekdays)').action(act(() => publicClient().getStockSessions()));
  readCommand(stock, 'holidays', 'Market closures and shortened days').action(act(() => publicClient().getStockHolidays()));
  readCommand(stock, 'securities', 'Tradable securities with per-session quantity filters').action(
    act(() => publicClient().getSecurities()),
  );

  readCommand(stock, 'quote <symbol>', 'Indicative RFQ quote from the stock quoter, e.g. AAPL or AAPL.US')
    .requiredOption('--side <side>', 'buy | sell (as the requester)', parseSide)
    .requiredOption('-q, --qty <qty>', 'base quantity (shares)', (v) => parseDecimal(v, 'qty'))
    .action(act((symbol: string, opts) => publicClient().getStockIndicativeQuote({ symbol, side: opts.side, quantity: opts.qty })));

  readCommand(stock, 'corporate-actions [symbol]', 'Splits and dividends from 45 days ago to 90 days ahead').action(
    act((symbol: string | undefined) => publicClient().getStockCorporateActions({ symbol })),
  );
}
