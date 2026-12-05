import type { Command } from 'commander';
import { registerAccountCommands } from './account';
import { registerAffiliateCommands } from './affiliate';
import { registerApiKeyCommands } from './apikey';
import { registerMarketCommands } from './market';
import { registerOrderCommands } from './order';
import { registerPositionCommands } from './position';
import { registerRawCommand } from './raw';
import { registerStreamCommands } from './stream';
import { registerWalletCommands } from './wallet';

export function registerArcusCommands(cmd: Command): void {
  registerMarketCommands(cmd);
  registerAccountCommands(cmd);
  registerOrderCommands(cmd);
  registerPositionCommands(cmd);
  registerWalletCommands(cmd);
  registerApiKeyCommands(cmd);
  registerAffiliateCommands(cmd);
  registerStreamCommands(cmd);
  registerRawCommand(cmd);
}
