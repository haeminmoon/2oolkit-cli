import type { Command } from 'commander';
import { action, parseInteger, parseList, readCommand } from '../../../core/cli';
import { parseIndex, publicClient } from './shared';

/**
 * Explorer API (public; separate base URL per env, e.g. https://explorer.elliot.ai/api on mainnet).
 * Docs: api/explorer-api/*.
 */
export function registerExplorer(cmd: Command): void {
  const ex = cmd.command('explorer').description('Explorer API (public): blocks, batches, tx logs, account logs/assets/positions, markets, search, stats');

  readCommand(ex, 'blocks', 'Recent blocks').action(action(async () => publicClient().getExplorerBlocks()));
  readCommand(ex, 'block <blockId>', 'One block').action(action(async (id: string) => publicClient().getExplorerBlock(parseIndex(id, 'blockId'))));
  readCommand(ex, 'batches', 'Recent batches').action(action(async () => publicClient().getExplorerBatches()));
  readCommand(ex, 'batch <batchId>', 'One batch').action(action(async (id: string) => publicClient().getExplorerBatch(parseIndex(id, 'batchId'))));
  readCommand(ex, 'log <hash>', 'One transaction log by hash').action(action(async (hash: string) => publicClient().getExplorerLog(hash)));

  readCommand(ex, 'account-logs <account>', 'Transaction logs of an account (L1 address or account index)')
    .option('--types <types>', 'pub_data_type filter, comma separated', parseList)
    .option('--limit <n>', 'page size (default 100)', (v) => parseInteger(v, 'limit'))
    .option('--offset <n>', 'offset (default 0)', (v) => parseInteger(v, 'offset'))
    .action(action(async (account: string, opts) => publicClient().getExplorerAccountLogs(account, { pubDataType: opts.types, limit: opts.limit, offset: opts.offset })));

  readCommand(ex, 'account-assets <account>', 'Assets of an account (L1 address or account index)').action(
    action(async (account: string) => publicClient().getExplorerAccountAssets(account)),
  );
  readCommand(ex, 'account-positions <account>', 'Positions of an account (L1 address or account index)').action(
    action(async (account: string) => publicClient().getExplorerAccountPositions(account)),
  );
  readCommand(ex, 'markets', 'All markets').action(action(async () => publicClient().getExplorerMarkets()));

  readCommand(ex, 'market-logs <symbol>', 'Latest logs of a market: perps by symbol ("eth"), spot as "eth-usdc"')
    .option('--limit <n>', 'page size (default 100)', (v) => parseInteger(v, 'limit'))
    .option('--offset <n>', 'offset (default 0)', (v) => parseInteger(v, 'offset'))
    .action(action(async (symbol: string, opts) => publicClient().getExplorerMarketLogs(symbol, { limit: opts.limit, offset: opts.offset })));

  readCommand(ex, 'search <query>', 'Search blocks, batches, transactions or accounts').action(action(async (q: string) => publicClient().explorerSearch(q)));
  readCommand(ex, 'tx-stats', 'Transaction stats (1h aggregation)').action(action(async () => publicClient().getExplorerTxStats('1h')));
  readCommand(ex, 'total', 'Total values').action(action(async () => publicClient().getExplorerTotal()));
}
