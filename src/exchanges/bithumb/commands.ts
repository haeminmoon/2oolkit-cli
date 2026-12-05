import type { Command } from 'commander';
import { registerAccountCommands } from './cli/account';
import { registerMarketCommands } from './cli/market';
import { registerOrderCommands } from './cli/order';
import { registerRawCommand } from './cli/raw';
import { registerStreamCommands } from './cli/stream';
import { registerTwapCommands } from './cli/twap';
import { registerWalletCommands } from './cli/wallet';

/**
 * `2oolkit bithumb …` command groups (./cli/<group>.ts); pure builders live in ./cli/builders.ts.
 *
 *   market   public market data, warnings, notices, legacy candlestick (6h/12h)
 *   account  balances, order chance, API keys, legacy fill history
 *   order    create/batch/get/list/open/closed/cancel + legacy stop-limit, market-by-quantity, cancel
 *   twap     TWAP orders
 *   wallet   deposits, withdrawals, fees, wallet status
 *   stream   WebSocket (public v1, private v2), NDJSON
 *   raw      any endpoint (JWT or legacy HMAC)
 */
export {
  buildBithumbLegacyMarket,
  buildBithumbOrder,
  buildBithumbStopLimit,
  checkBithumbOrderFields,
  checkHistoryWindow,
  checkStateFlags,
  buildBithumbTwap,
  buildBithumbWithdraw,
  parseBithumbBatch,
  parseBithumbInterval,
  parseListStates,
  splitBithumbMarket,
} from './cli/builders';

export function registerBithumbCommands(cmd: Command): void {
  registerMarketCommands(cmd);
  registerAccountCommands(cmd);
  registerOrderCommands(cmd);
  registerTwapCommands(cmd);
  registerWalletCommands(cmd);
  registerStreamCommands(cmd);
  registerRawCommand(cmd);
}
