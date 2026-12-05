import { Command } from 'commander';
import { registerAccountCommands } from './account';
import { registerBuilderCommands } from './builder';
import { registerKeyCommands } from './keys';
import { registerMarketCommands } from './market';
import { registerOrderCommands } from './order';
import { registerPositionCommands } from './position';
import { registerPrintCommands } from './print';
import { registerRawCommand } from './raw';
import { registerStreamCommands } from './stream';
import { registerVaultCommands } from './vault';
import { registerSubaccountCommands, registerWalletCommands } from './wallet';

export function registerPacificaCommands(cmd: Command): void {
  registerMarketCommands(cmd);
  registerAccountCommands(cmd); // account + twofa
  registerOrderCommands(cmd); // order + twap + strategy
  registerPositionCommands(cmd);
  registerPrintCommands(cmd);
  registerWalletCommands(cmd);
  registerSubaccountCommands(cmd);
  registerKeyCommands(cmd); // agent + apikey
  registerVaultCommands(cmd);
  registerBuilderCommands(cmd);
  registerStreamCommands(cmd);
  registerRawCommand(cmd);
}
