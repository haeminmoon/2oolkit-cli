import type { Command } from 'commander';
import { registerAccountCommands } from './cli/account';
import { registerLendingCommands } from './cli/lending';
import { registerMarketCommands } from './cli/market';
import { registerOrderCommands } from './cli/order';
import { registerRawCommand } from './cli/raw';
import { registerStreamCommands } from './cli/stream';
import { registerSubaccountCommands } from './cli/subaccount';
import { registerWalletCommands } from './cli/wallet';

/**
 * `2oolkit upbit …` command groups. Each group lives in ./cli/<group>.ts; the pure flag → request
 * builders are in ./cli/builders.ts (re-exported here for tests and other modules to copy).
 *
 *   market      quotation (public)
 *   account     balances, order chance, API keys
 *   order       create/test/get/list/cancel/replace
 *   wallet      deposits, withdrawals, travel rule, wallet status
 *   subaccount  pockets and transfers between them
 *   lending     코인빌리기 (borrow against collateral, KR main pocket)
 *   stream      WebSocket (public + private), NDJSON
 *   raw         any endpoint
 */
export {
  buildUpbitOrder,
  buildUpbitReplace,
  parseUpbitCollaterals,
  parseUpbitInterval,
  toUpbitCancelSide,
} from './cli/builders';
export { buildUpbitLending, buildUpbitRepay } from './cli/lending';
export { buildUpbitWithdraw } from './cli/wallet';
export { withDepth } from './cli/stream';

export function registerUpbitCommands(cmd: Command): void {
  registerMarketCommands(cmd);
  registerAccountCommands(cmd);
  registerOrderCommands(cmd);
  registerWalletCommands(cmd);
  registerSubaccountCommands(cmd);
  registerLendingCommands(cmd);
  registerStreamCommands(cmd);
  registerRawCommand(cmd);
}
