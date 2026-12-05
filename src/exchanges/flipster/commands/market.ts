import type { Command } from 'commander';
import { action, parseInteger, parseList, parseTime, readCommand } from '../../../core/cli';
import { buildKlineQuery, parseIntervalOpt, parseKlineLimit, privateClient, publicClient } from './shared';

export function registerMarketCommands(cmd: Command): void {
  const market = cmd
    .command('market')
    .description('Market data. Flipster authenticates market data too: only `time` and `ping` work without credentials');

  readCommand(market, 'time', 'Server time (nanoseconds) — public')
    .action(action(async () => publicClient().getServerTime()));

  readCommand(market, 'ping', 'Service liveliness check — public, prints {} when up')
    .action(action(async () => publicClient().ping()));

  readCommand(market, 'symbols', 'Symbols tradable through the API (spot + perpetualSwap); differs from the app listing')
    .option('--check <symbols>', 'comma-separated symbols to verify; exits 1 listing any that are not tradable', parseList)
    .action(
      action(async (opts) => {
        const client = privateClient();
        if (opts.check) {
          await client.assertSymbolsTradable(opts.check);
          return { tradable: opts.check };
        }
        return client.getTradableSymbols();
      }),
    );

  readCommand(market, 'contracts [symbol]', 'Contract specs: tick size, unit qty, notional limits, margin rates, max leverage')
    .action(action(async (symbol?: string) => privateClient().getContractInfo({ symbol })));

  readCommand(market, 'ticker [symbol]', 'Ticker (last/bid/ask/mark/index, 24h volume, OI, funding); all symbols when omitted')
    .action(action(async (symbol?: string) => privateClient().getTicker({ symbol })));

  readCommand(market, 'funding [symbol]', 'Current/last funding rate and next funding time; all perps when omitted')
    .action(action(async (symbol?: string) => privateClient().getFundingInfo({ symbol })));

  readCommand(market, 'kline <symbol>', 'Candles [startTime(ns), open, high, low, close, volume, turnover]')
    .option('-i, --interval <interval>', '1,3,5,15,30,60,120,180,240,360,720,1D,1W,1M (or 1m,1h,4h,1d,1w)', parseIntervalOpt, '60')
    .option('--start <time>', 'start time (epoch ms/s or ISO); default end − interval × limit', (v) => parseTime(v, 'start'))
    .option('--end <time>', 'end time (epoch ms/s or ISO); default now', (v) => parseTime(v, 'end'))
    .option('--limit <n>', 'candles to return, 100–1000 (server default 100)', parseKlineLimit)
    .action(
      action(async (symbol: string, opts) =>
        privateClient().getKline(buildKlineQuery({ symbol, interval: opts.interval, start: opts.start, end: opts.end, limit: opts.limit })),
      ),
    );

  readCommand(market, 'orderbook <symbol>', 'Order book snapshot (bids/asks as [price, qty])')
    .option('--limit <n>', 'depth levels (mentioned in the docs prose; not in the OpenAPI spec)', (v) => parseInteger(v, 'limit'))
    .action(action(async (symbol: string, opts) => privateClient().getOrderbook({ symbol, limit: opts.limit })));
}
