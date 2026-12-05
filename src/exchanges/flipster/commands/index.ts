import type { Command } from 'commander';
import { registerAccountCommands } from './account';
import { registerAffiliateCommands } from './affiliate';
import { registerMarketCommands } from './market';
import { registerOrderCommands } from './order';
import { registerPositionCommands } from './position';
import { registerRawCommand } from './raw';
import { registerStreamCommands } from './stream';

export function registerFlipsterCommands(cmd: Command): void {
  registerMarketCommands(cmd);
  registerAccountCommands(cmd);
  registerOrderCommands(cmd);
  registerPositionCommands(cmd);
  registerStreamCommands(cmd);
  registerAffiliateCommands(cmd);
  registerRawCommand(cmd);
}

export {
  buildClosePosition,
  buildHistoryQuery,
  buildKlineQuery,
  buildLeverage,
  buildMarginAdjust,
  buildOpenPosition,
  buildPlaceOrder,
  buildTpSl,
  buildUpdatePositionSize,
} from './shared';
export { buildRawRequest } from './raw';
