import type { Command } from 'commander';
import { registerAccount } from './account';
import { registerAlpha } from './alpha';
import { registerBot } from './bot';
import { registerEvent } from './event';
import { registerInstitution } from './institution';
import { registerMargin } from './margin';
import { registerMarket } from './market';
import { registerOrder } from './order';
import { registerPosition } from './position';
import { registerPreUpgrade } from './preupgrade';
import { registerRaw } from './raw';
import { registerRfq } from './rfq';
import { registerStrategy } from './strategy';
import { registerStream } from './stream';
import { registerSubaccount } from './subaccount';
import { registerWallet } from './wallet';

export function registerBybitCommands(cmd: Command): void {
  registerMarket(cmd);
  registerAccount(cmd); // also registers `apikey`
  registerOrder(cmd);
  registerStrategy(cmd);
  registerPosition(cmd);
  registerMargin(cmd);
  registerBot(cmd);
  registerRfq(cmd);
  registerEvent(cmd);
  registerAlpha(cmd);
  registerWallet(cmd);
  registerSubaccount(cmd);
  registerPreUpgrade(cmd);
  registerInstitution(cmd);
  registerStream(cmd);
  registerRaw(cmd);
}
