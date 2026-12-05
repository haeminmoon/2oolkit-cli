import type { Command } from 'commander';
import { registerAccount } from './account';
import { registerMarket } from './market';
import { registerOrder } from './order';
import { registerPosition } from './position';
import { registerRaw } from './raw';
import { registerStream } from './stream';
import { registerSubaccount } from './subaccount';
import { registerVault } from './vault';
import { registerWallet } from './wallet';

export function registerGrvtCommands(cmd: Command): void {
  registerMarket(cmd);
  registerAccount(cmd);
  registerOrder(cmd); // also `algo` and `rfq`
  registerPosition(cmd);
  registerWallet(cmd);
  registerSubaccount(cmd);
  registerVault(cmd);
  registerStream(cmd);
  registerRaw(cmd);
}

export { orderInputFromFlags, FileSessionStore } from './shared';
export { transferInputFromFlags, bridgeQuoteFromFlags } from './wallet';
export { chaseOrderFromFlags } from './order';
export { builderPermissions } from './account';
