import type { Command } from 'commander';
import { registerAccountCommands } from './account';
import { registerMarketCommands } from './market';
import { registerOrderCommands } from './order';
import { registerPositionCommands } from './position';
import { registerRawCommand } from './raw';
import { registerStreamCommands } from './stream';
import { registerOutcomeCommands, registerSubaccountCommands, registerTwapCommands, registerVaultCommands, registerWalletCommands } from './wallet';

export function registerHyperliquidCommands(cmd: Command): void {
  registerMarketCommands(cmd);
  registerAccountCommands(cmd);
  registerOrderCommands(cmd);
  registerTwapCommands(cmd);
  registerPositionCommands(cmd);
  registerWalletCommands(cmd);
  registerSubaccountCommands(cmd);
  registerVaultCommands(cmd);
  registerOutcomeCommands(cmd);
  registerStreamCommands(cmd);
  registerRawCommand(cmd);
}
