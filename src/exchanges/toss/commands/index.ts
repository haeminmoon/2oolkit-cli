import type { Command } from 'commander';
import { registerAccount } from './account';
import { registerAuth } from './auth';
import { registerConditional } from './conditional';
import { registerIndicator } from './indicator';
import { registerMarket } from './market';
import { registerOrder } from './order';
import { registerRaw } from './raw';
import { registerSector } from './sector';
import { registerStock } from './stock';
import { registerStream } from './stream';

export function registerTossCommands(cmd: Command): void {
  registerMarket(cmd);
  registerStock(cmd);
  registerIndicator(cmd);
  registerSector(cmd);
  registerAccount(cmd);
  registerOrder(cmd);
  registerConditional(cmd);
  registerStream(cmd);
  registerAuth(cmd);
  registerRaw(cmd);
}
