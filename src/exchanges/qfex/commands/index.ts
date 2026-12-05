import type { Command } from 'commander';
import { registerAccountCommands } from './account';
import { registerBuilderCommands } from './builder';
import { registerMarketCommands } from './market';
import { registerOrderCommands } from './order';
import { registerPositionCommands } from './position';
import { registerRawCommands } from './raw';
import { registerStreamCommands } from './stream';
import { registerSubaccountCommands } from './subaccount';
import { registerWalletCommands } from './wallet';

export function registerQfexCommands(cmd: Command): void {
  registerMarketCommands(cmd);
  registerAccountCommands(cmd);
  registerOrderCommands(cmd);
  registerPositionCommands(cmd);
  registerWalletCommands(cmd);
  registerSubaccountCommands(cmd);
  registerBuilderCommands(cmd);
  registerStreamCommands(cmd);
  registerRawCommands(cmd);
}

export { buildOrderFromFlags, mergeModify, parseStopType, previewModify, modifyFieldsFromLiveOrder } from './order';
export { bankAccountFromFlags } from './wallet';
export { readMessageArg } from './builder';
export { QFEX_READ_ONLY_WS_TYPES } from './raw';
