import type { Command } from 'commander';
import { registerAccountCommands } from './account';
import { registerBorrowCommands } from './borrow';
import { registerMarketCommands } from './market';
import { registerOrderCommands } from './order';
import { registerPositionCommands } from './position';
import { registerRawCommand } from './raw';
import { registerRfqCommands } from './rfq';
import { registerStockCommands } from './stock';
import { registerStreamCommands } from './stream';
import { registerWalletCommands } from './wallet';

export function registerBackpackCommands(cmd: Command): void {
  registerMarketCommands(cmd);
  registerAccountCommands(cmd);
  registerOrderCommands(cmd);
  registerPositionCommands(cmd);
  registerBorrowCommands(cmd);
  registerWalletCommands(cmd);
  registerRfqCommands(cmd);
  registerStockCommands(cmd);
  registerStreamCommands(cmd);
  registerRawCommand(cmd);
}

export { buildOrderPayload, parseBatchOrders } from './order';
export { buildCloseOrder } from './position';
export { buildAccountUpdate } from './account';
export { buildWithdrawal } from './wallet';
export { buildRfq } from './rfq';
export { buildRawRequest } from './raw';
export { resolveKlineWindow } from './market';
