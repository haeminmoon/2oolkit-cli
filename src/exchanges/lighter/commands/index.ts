import type { Command } from 'commander';
import { registerAccount } from './account';
import { registerBinaryOptions } from './bo';
import { registerExplorer } from './explorer';
import { registerApiKey } from './keys';
import { registerMarket } from './market';
import { registerPool, registerRaw, registerRfq, registerSubaccount, registerTx } from './misc';
import { registerOrder } from './order';
import { registerPosition } from './position';
import { registerStream } from './stream';
import { registerWallet } from './wallet';

export function registerLighterCommands(cmd: Command): void {
  registerMarket(cmd); // market + system
  registerAccount(cmd);
  registerOrder(cmd);
  registerPosition(cmd);
  registerWallet(cmd);
  registerSubaccount(cmd);
  registerApiKey(cmd);
  registerPool(cmd);
  registerRfq(cmd);
  registerBinaryOptions(cmd);
  registerTx(cmd);
  registerExplorer(cmd);
  registerStream(cmd);
  registerRaw(cmd);
}
